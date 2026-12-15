"use client";

import type { ReactNode } from "react";

/** One image attachment the viewer can show. */
export interface ViewerItem {
  readonly id: string;
  /** The authenticated download route; the same one the download link uses. */
  readonly src: string;
  readonly name: string;
  readonly contentType: string;
}

export interface ImageViewerProps {
  readonly items: readonly ViewerItem[];
  /** The item on show, or `null` while the viewer is closed. */
  readonly index: number | null;
  readonly onIndexChange: (index: number) => void;
  readonly onClose: () => void;
  /** The expense beside the receipt, from `lg` up. */
  readonly details?: ReactNode;
}

/**
 * Stub. The contract between the viewer and its call sites; the viewer itself
 * replaces this body.
 */
export function ImageViewer(_props: ImageViewerProps): ReactNode {
  return null;
}
