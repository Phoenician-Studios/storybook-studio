import type { ChildAvatar as ChildAvatarKey } from "@storybook-studio/db/access";

// The preset avatars (SS-63): drawn animal faces in the style of the UI
// mockups (Kid sign-in and Settings boards). A child's avatar is always one
// of these keys, never a photo or an upload.

interface AvatarArt {
  readonly label: string;
  readonly bg: string;
  readonly face: string;
  /** Ears, horns or crest above the face. */
  readonly top: string;
}

export const avatarArt: Readonly<Record<ChildAvatarKey, AvatarArt>> = {
  "avatar-fox": { label: "Fox", bg: "#FCE3DC", face: "#F08A5D", top: "M12 28L16 8l14 10zM52 28L48 8 34 18z" },
  "avatar-bear": { label: "Bear", bg: "#F4EEE3", face: "#B07A4F", top: "M10 22a8 8 0 1116 0zM38 22a8 8 0 1116 0z" },
  "avatar-owl": { label: "Owl", bg: "#EFEAFD", face: "#8C6BD9", top: "M14 24l4-14 10 10zM50 24l-4-14-10 10z" },
  "avatar-cat": { label: "Cat", bg: "#E6EEFA", face: "#8FB8E8", top: "M13 24l6-14 8 10zM51 24l-6-14-8 10z" },
  "avatar-bunny": { label: "Bunny", bg: "#F7D1DA", face: "#E9A0B4", top: "M20 22c-4-10-4-18 0-20s6 10 4 20zM44 22c4-10 4-18 0-20s-6 10-4 20z" },
  "avatar-frog": { label: "Frog", bg: "#EAF6E4", face: "#6BAF5B", top: "M14 22a7 7 0 1114 0zM36 22a7 7 0 1114 0z" },
};

export function ChildAvatar({ avatar, size = 48 }: { readonly avatar: string; readonly size?: number }) {
  const art = avatarArt[avatar as ChildAvatarKey] ?? avatarArt["avatar-fox"];
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden="true" focusable="false">
      <circle cx="32" cy="32" r="32" fill={art.bg} />
      <path d={art.top} fill={art.face} />
      <circle cx="32" cy="38" r="20" fill={art.face} />
      <circle cx="25" cy="36" r="3" fill="#1E2740" />
      <circle cx="39" cy="36" r="3" fill="#1E2740" />
      <path d="M27 45q5 4 10 0" stroke="#1E2740" strokeWidth="2.4" fill="none" strokeLinecap="round" />
    </svg>
  );
}
