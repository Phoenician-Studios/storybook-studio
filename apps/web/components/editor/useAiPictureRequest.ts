import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import type { AiVersionFeature, PagePictureView } from "@/components/ai/types";
import type { AiVersionActionResult } from "@/lib/aiVersions/actions";
import { flushPendingSaves } from "@/lib/editor/pendingSaves";
import { noteActionError } from "@/lib/outdatedPage";

/** How often a panel asks how its request is going, and for how long before it gives up waiting. */
export const pictureRequestPollMs = 3000;
export const pictureRequestMaxPolls = 100;

/** The page's latest request: its status and how many versions it stored. */
export interface PictureRequestStatus {
  readonly status: "queued" | "running" | "done" | "failed";
  readonly versionsSaved: number;
}

/** `Refusal` holds the reasons a panel explains; every other one is "failed". */
export type PictureRequestResult<Refusal extends string = never> =
  | { readonly ok: true; readonly request: PictureRequestStatus | null }
  | { readonly ok: false; readonly reason: "signed_out" | "failed" | Refusal };

/** The server actions that put a version in the book, or take it out again. */
export interface PictureChoiceActions {
  readonly choose: (input: { pageId: string; versionId: string }) => Promise<AiVersionActionResult>;
  readonly keepOriginal: (input: { pageId: string }) => Promise<AiVersionActionResult>;
}

export type PictureRequestPhase<Refusal extends string> =
  | { readonly kind: "idle" }
  | { readonly kind: "asking" }
  | { readonly kind: "working" }
  | { readonly kind: "picking"; readonly opened: number }
  | { readonly kind: "saving"; readonly opened: number }
  | { readonly kind: "saved"; readonly original: boolean }
  | { readonly kind: "none_made" }
  | { readonly kind: "refused"; readonly reason: Refusal }
  | { readonly kind: "unavailable" };

const open = (status: PictureRequestStatus["status"]) => status === "queued" || status === "running";

/**
 * One AI picture request on a page, from asking to choosing: shared by Magic
 * Polish (SS-84) and page pictures (SS-237). While the request is queued or
 * running it asks how it is going, then reloads the page's view so the
 * versions that passed moderation appear, and opens the picker. `picture`
 * holds only this feature's versions. A failure never says why, apart from
 * the `refusals` the panel explains.
 */
export function useAiPictureRequest<Refusal extends string = never>({
  pageId,
  feature,
  picture,
  latest,
  drawingSaves,
  request,
  status,
  choices,
  refusals = [],
  onPictureChange,
}: {
  pageId: string;
  feature: AiVersionFeature;
  /** The page's picture: the original and the versions that passed moderation, from the server. */
  picture: PagePictureView;
  /** The page's latest request when the page loaded. */
  latest: PictureRequestStatus | null;
  /**
   * How many drawing saves have landed since the page loaded. A save makes a
   * new original, so versions that go with the one before it are no longer
   * offered (the server lists only the current original's).
   */
  drawingSaves: number;
  request: () => Promise<PictureRequestResult<Refusal>>;
  status: (input: { pageId: string }) => Promise<PictureRequestResult>;
  choices: PictureChoiceActions;
  refusals?: readonly Refusal[];
  /** The picture the book shows after a choice (an AI version or the original). */
  onPictureChange: (picture: PagePictureView) => void;
}) {
  const router = useRouter();
  const [phase, setPhase] = useState<PictureRequestPhase<Refusal>>(() => (latest !== null && open(latest.status) ? { kind: "working" } : { kind: "idle" }));
  // The picture after a choice, until the server sends a fresher one.
  const [chosen, setChosen] = useState<{ readonly from: PagePictureView; readonly picture: PagePictureView } | null>(null);
  // The drawing saves counted when this picture came from the server (Codex, PR #114).
  const [pictureAt, setPictureAt] = useState({ picture, saves: drawingSaves });
  if (pictureAt.picture !== picture) setPictureAt({ picture, saves: drawingSaves });
  const redrawn = drawingSaves > pictureAt.saves;
  const fromServer = chosen !== null && chosen.from === picture ? chosen.picture : picture;
  const shown: PagePictureView = redrawn
    ? { ...fromServer, versions: [], shownVersionId: null }
    : { ...fromServer, versions: fromServer.versions.filter((v) => v.feature === feature) };
  const opening = useRef(0);
  const nextOpening = () => (opening.current += 1);

  useEffect(() => {
    if (phase.kind !== "working") return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let polls = 0;
    const check = async () => {
      polls += 1;
      let result: PictureRequestResult;
      try {
        result = await status({ pageId });
      } catch (error) {
        noteActionError(error);
        result = { ok: false, reason: "failed" };
      }
      if (stopped) return;
      if (!result.ok || result.request === null || result.request.status === "failed") {
        setPhase({ kind: "unavailable" });
        return;
      }
      if (result.request.status === "done") {
        if (result.request.versionsSaved === 0) {
          setPhase({ kind: "none_made" });
          return;
        }
        // The versions come with the page's view, with signed URLs and labels.
        router.refresh();
        setPhase({ kind: "picking", opened: nextOpening() });
        return;
      }
      if (polls >= pictureRequestMaxPolls) {
        setPhase({ kind: "unavailable" });
        return;
      }
      timer = setTimeout(() => void check(), pictureRequestPollMs);
    };
    timer = setTimeout(() => void check(), pictureRequestPollMs);
    return () => {
      stopped = true;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [phase.kind, pageId, status, router]);

  const ask = async () => {
    setPhase({ kind: "asking" });
    try {
      // The request works from the saved page: send what the editor hasn't saved yet.
      if (!(await flushPendingSaves())) {
        setPhase({ kind: "unavailable" });
        return;
      }
      const result = await request();
      if (!result.ok) {
        const explained = refusals.find((reason) => reason === result.reason);
        setPhase(explained === undefined ? { kind: "unavailable" } : { kind: "refused", reason: explained });
      } else if (result.request === null) setPhase({ kind: "unavailable" });
      else if (result.request.status === "done") {
        router.refresh();
        setPhase({ kind: "picking", opened: nextOpening() });
      } else if (open(result.request.status)) setPhase({ kind: "working" });
      else setPhase({ kind: "unavailable" });
    } catch (error) {
      noteActionError(error);
      setPhase({ kind: "unavailable" });
    }
  };

  const confirm = useCallback(
    async (versionId: string | null, opened: number) => {
      setPhase({ kind: "saving", opened });
      try {
        // A drawing still saving would replace the original under the choice: let it land first.
        if (!(await flushPendingSaves())) {
          setPhase({ kind: "unavailable" });
          return;
        }
        const result = versionId === null ? await choices.keepOriginal({ pageId }) : await choices.choose({ pageId, versionId });
        if (!result.ok) {
          // The versions may be of an older drawing now: fetch what the server offers.
          router.refresh();
          setPhase({ kind: "unavailable" });
          return;
        }
        setChosen({ from: picture, picture: result.picture });
        onPictureChange(result.picture);
        setPhase({ kind: "saved", original: result.picture.shownVersionId === null });
      } catch (error) {
        noteActionError(error);
        setPhase({ kind: "unavailable" });
      }
    },
    [choices, pageId, onPictureChange, picture, router],
  );

  return {
    phase,
    shown,
    /** A request is being asked for or made: nothing else can be asked. */
    busy: phase.kind === "asking" || phase.kind === "working",
    ask,
    confirm,
    openPicker: () => setPhase({ kind: "picking", opened: nextOpening() }),
    close: () => setPhase({ kind: "idle" }),
  };
}
