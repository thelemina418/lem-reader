export type AppIcon = {
  file: string;
  purpose: "any" | "maskable" | "apple" | "social";
  size: number;
  width?: number;
  height?: number;
  markWidth: number;
  tile: "rounded" | "full";
};
export const PAPER: string;
export const INK: string;
export const APP_ICONS: readonly AppIcon[];
export function markBox(icon: AppIcon): { x: number; y: number; width: number; height: number };
export function iconSvg(icon: AppIcon, brandSvg: string): string;
