// What the read-back endpoint (SS-78) answers. A successful answer is the
// audio itself (`audio/mpeg`, played once, never stored). A refusal is this
// JSON: never a reason that tells a child why the server refused.

export type ReadBackFailure = { readonly ok: false; readonly reason: "unavailable" | "needs_words" | "signed_out" };

/** What the editor's "Hear my page" button gets back. */
export type ReadBackResult = { readonly ok: true; readonly audio: Blob } | ReadBackFailure;

export const readBackAudioType = "audio/mpeg";
