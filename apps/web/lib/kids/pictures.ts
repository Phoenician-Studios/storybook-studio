// The picture password (SS-64). A child's secret is the same 4 digits as
// their PIN: each picture stands for one digit, so a Junior child taps 4
// pictures and an Explorer child can type the digits. Only the digits reach
// the server, which checks them against the PIN hash (child_profile.pin_hash).
// Pictures and their names follow the Kid sign-in board in the UI mockups,
// plus a tenth (Cloud) so every digit has one.

export interface PasswordPicture {
  readonly digit: string;
  readonly name: string;
  readonly fill: string;
  readonly bg: string;
  /** SVG path in a 24×24 box. */
  readonly d: string;
}

export const passwordPictures: readonly PasswordPicture[] = [
  { digit: "1", name: "Sun", fill: "#B97700", bg: "#FFF4E2", d: "M12 7a5 5 0 110 10 5 5 0 010-10zM11 1h2v4h-2zM11 19h2v4h-2zM1 11h4v2H1zM19 11h4v2h-4zM4.2 5.6l1.4-1.4 2.8 2.8-1.4 1.4zM15.6 17l1.4-1.4 2.8 2.8-1.4 1.4zM4.2 18.4l2.8-2.8 1.4 1.4-2.8 2.8zM15.6 7l2.8-2.8 1.4 1.4L17 8.4z" },
  { digit: "2", name: "Tree", fill: "#3E8A33", bg: "#EAF6E4", d: "M12 2l7 10h-4l5 7H4l5-7H5zM11 19h2v4h-2z" },
  { digit: "3", name: "Heart", fill: "#C94A2A", bg: "#FCE3DC", d: "M12 21s-8-5-8-11a4.5 4.5 0 018-2.8A4.5 4.5 0 0120 10c0 6-8 11-8 11z" },
  { digit: "4", name: "Fish", fill: "#2C6FA3", bg: "#E6EEFA", d: "M3 12c3-5 9-6 13-2l5-3v10l-5-3c-4 4-10 3-13-2zM8 11a1 1 0 100 2 1 1 0 000-2z" },
  { digit: "5", name: "Moon", fill: "#5B3FB8", bg: "#EFEAFD", d: "M15 3a9 9 0 100 18 8 8 0 01-6-9 8 8 0 016-9z" },
  { digit: "6", name: "Star", fill: "#A86C00", bg: "#FDEFD3", d: "M12 2l3 6.5 7 .8-5.2 4.8 1.5 7-6.3-3.6-6.3 3.6 1.5-7L2 9.3l7-.8z" },
  { digit: "7", name: "Boat", fill: "#0B6E6A", bg: "#DDF1EF", d: "M11 3h2v9h7l-3 6H7l-3-6h7zM12 4l6 7h-6z" },
  { digit: "8", name: "Apple", fill: "#B3261E", bg: "#FBE4E2", d: "M12 7c2-2 7-2 8 3s-3 11-6 11c-1 0-1.5-.5-2-.5s-1 .5-2 .5c-3 0-7-6-6-11s6-5 8-3zM12 7c0-2 1-4 3-5" },
  { digit: "9", name: "Flower", fill: "#C2477A", bg: "#F7D1DA", d: "M12 8a3 3 0 110 6 3 3 0 010-6zM12 1a3.5 3.5 0 013.5 4.5 3.5 3.5 0 01-7 0A3.5 3.5 0 0112 1zM12 21a3.5 3.5 0 01-3.5-4.5 3.5 3.5 0 017 0A3.5 3.5 0 0112 21zM2 11a3.5 3.5 0 014.5-3.5 3.5 3.5 0 010 7A3.5 3.5 0 012 11zM22 11a3.5 3.5 0 01-4.5 3.5 3.5 3.5 0 010-7A3.5 3.5 0 0122 11z" },
  { digit: "0", name: "Cloud", fill: "#4A6A8C", bg: "#EEF2F7", d: "M7 19a5 5 0 01-.6-10A6.5 6.5 0 0118.8 8.5 4.5 4.5 0 0118 19z" },
];

/** The pictures for a PIN, for showing a parent their child's picture password. Unknown characters are skipped. */
export function picturesForPin(pin: string): PasswordPicture[] {
  return [...pin].flatMap((digit) => passwordPictures.filter((p) => p.digit === digit));
}
