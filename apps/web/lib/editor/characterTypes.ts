// What the character library's server actions (SS-75) return, apart from
// the actions themselves so client code can use the types without reaching
// the data-access layer.

/** A character as the editor shows it. */
export interface CharacterTile {
  readonly id: string;
  /** A short-lived signed URL (same origin). */
  readonly imageUrl: string;
  readonly canRemove: boolean;
}

export type Failure = { readonly ok: false; readonly reason: "signed_out" | "failed" };
export type CharacterUploadResult = { readonly ok: true; readonly characterId: string; readonly url: string } | Failure;
export type CharacterListResult = { readonly ok: true; readonly characters: readonly CharacterTile[] } | Failure;
export type CharacterRemoveResult = { readonly ok: true } | Failure;
