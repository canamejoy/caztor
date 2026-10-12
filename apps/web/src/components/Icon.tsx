import type { ReactNode } from "react";

export type IconName = "file" | "folder" | "file-plus" | "folder-plus" | "upload" | "pencil" | "trash" | "chevron";

const PATHS: Record<IconName, ReactNode> = {
  file: <path d="M4 1.75h5.5L13 5.25v9H4zM9.5 1.75v3.5H13" />,
  folder: <path d="M1.75 3.75h4l1.5 1.5h7v8h-12.5z" />,
  "file-plus": <path d="M4 1.75h5.5L13 5.25v9H4zM9.5 1.75v3.5H13M8.5 8v4M6.5 10h4" />,
  "folder-plus": <path d="M1.75 3.75h4l1.5 1.5h7v8h-12.5zM8 7.5v4M6 9.5h4" />,
  upload: <path d="M8 10.5v-8M4.75 5.5 8 2.25l3.25 3.25M2.5 10.5v3h11v-3" />,
  pencil: <path d="m10.5 2.5 3 3-8 8H2.5v-3zM9 4l3 3" />,
  trash: <path d="M2.5 4.25h11M6 4.25v-2h4v2M4 4.25l.5 9.5h7l.5-9.5M6.75 7v4.5M9.25 7v4.5" />,
  chevron: <path d="m6 3.5 4.5 4.5L6 12.5" />,
};

interface IconProps {
  name: IconName;
  className?: string;
}

/** A 16 px line icon that takes the text color. Decorative: the button around it carries the label. */
export function Icon({ name, className }: IconProps) {
  return (
    <svg
      className={className}
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.25"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {PATHS[name]}
    </svg>
  );
}
