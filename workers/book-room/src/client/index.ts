// The typed client for a book's live editing room (SS-121), for the editor.
// Browser-safe: Yjs, lib0 and zod only, no runtime or data-access imports.
export { BookRoomClient, type BookRoomClientOptions, type BookRoomState, type BookRoomStatus, type RoomWebSocket } from "./provider";
export { bookIdFromRoomPath, bookRoomPath } from "./path";
export { closeCodes, pageRootName, type PersonKey } from "../core/protocol";
