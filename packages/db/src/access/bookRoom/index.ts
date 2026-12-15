// The live editing room's data access (SS-121), as its own entry point
// (`@storybook-studio/db/access/book-room`): the Durable Object in
// workers/book-room, the web app's WebSocket upgrade and the retention job
// import it. Every function authorizes through the policy layer first; the
// authorization coverage check reads this index too.
export {
  BookRoomSessionEndedError,
  checkBookRoomAccess,
  openBookRoom,
  writeBackPageText,
  type BookRoomAccess,
  type BookRoomPage,
  type BookRoomTicket,
} from "./room";
export { purgeDeletedBookRooms, type BookRoomPurger, type BookRoomPurgeResult } from "./purge";
