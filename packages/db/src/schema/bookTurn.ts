import { sql } from "drizzle-orm";
import { check, index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { oneOf, timestamp } from "./columns";
import { turnTasks } from "./enums";
import { childProfile, family, parentUser } from "./family";
import { book } from "./book";

/**
 * Whose turn it is on a book (SS-89, product plan §4 "Async turns"): one row
 * per book, replaced each time someone passes the turn. The next person is a
 * child of the family or a grown-up account, never both; optionally which
 * page and what to do on it. IDs and a page number only: no note, no names.
 * Deleted with the book, the family or the person (the turn then just ends).
 * Retention: part of the book (`books_and_account`).
 */
export const bookTurn = sqliteTable(
  "book_turn",
  {
    bookId: text("book_id")
      .primaryKey()
      .references(() => book.id, { onDelete: "cascade" }),
    familyId: text("family_id")
      .notNull()
      .references(() => family.id, { onDelete: "cascade" }),
    childProfileId: text("child_profile_id").references(() => childProfile.id, { onDelete: "cascade" }),
    parentUserId: text("parent_user_id").references(() => parentUser.id, { onDelete: "cascade" }),
    /** The page to work on (0-based position), or null for "anywhere". */
    pagePosition: integer("page_position"),
    task: text("task", { enum: turnTasks }).notNull(),
    passedAt: timestamp("passed_at").notNull(),
  },
  (t) => [
    index("book_turn_family_idx").on(t.familyId),
    index("book_turn_child_idx").on(t.childProfileId),
    index("book_turn_parent_idx").on(t.parentUserId),
    check("book_turn_task_check", oneOf(t.task, turnTasks)),
    check("book_turn_one_person_check", sql`(${t.childProfileId} IS NULL) <> (${t.parentUserId} IS NULL)`),
    check("book_turn_page_check", sql`${t.pagePosition} IS NULL OR ${t.pagePosition} >= 0`),
  ],
);
