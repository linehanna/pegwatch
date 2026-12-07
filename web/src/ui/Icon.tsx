// Minimal line icons (24×24, stroke = currentColor). Drawn for PegWatch; no icon library needed.
const paths: Record<string, string> = {
  overview: "M3 13h7V3H3zM14 21h7V11h-7zM3 21h7v-4H3zM14 7h7V3h-7z",
  desk: "M3 12h4l3-8 4 16 3-8h4",
  feed: "M4 19V5M4 19h16M8 15l3-4 3 2 5-6",
  learn: "M2 9l10-5 10 5-10 5zM6 11v5c3 2 9 2 12 0v-5",
  scenarios: "M12 3v4M12 17v4M3 12h4M17 12h4M12 12m-4 0a4 4 0 1 0 8 0a4 4 0 1 0-8 0",
  ops: "M12 14l4-4M3.5 18a9 9 0 1 1 17 0M12 14m-1 0a1 1 0 1 0 2 0a1 1 0 1 0-2 0",
  about: "M12 8h.01M11 12h1v5h1M12 21a9 9 0 1 1 0-18a9 9 0 0 1 0 18z",
};

export function Icon({ name }: { name: keyof typeof paths | string }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden>
      <path d={paths[name] ?? paths.about} />
    </svg>
  );
}
