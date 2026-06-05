/**
 * Billboard icons for the Events layer.
 *
 * ACLED conflict events → solid red pin drawn on canvas.
 * GDACS disaster events → colored circle with an emoji center, tinted by alert level.
 * GDELT news/conflict events → small diamond colored by CAMEO QuadClass
 *   (1 green / 2 teal / 3 amber / 4 red).
 * ASAM piracy incidents → violet emoji circle with a skull-and-crossbones center.
 *
 * All icons are lazily rasterized once onto HTMLCanvas elements and stored as
 * PNG data-URLs so Cesium dedupes them into a single texture per type/level.
 */

/** Render a circle on a canvas and return its PNG data-URL. */
function circleCanvas(size: number, fill: string, strokeColor: string): string {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  const r = size / 2 - 2;
  ctx.beginPath();
  ctx.arc(size / 2, size / 2, r, 0, Math.PI * 2);
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.strokeStyle = strokeColor;
  ctx.lineWidth = 2;
  ctx.stroke();

  return canvas.toDataURL('image/png');
}

/** Render an emoji centered over a filled circle background. */
function emojiCircleCanvas(size: number, emoji: string, fill: string, stroke: string): string {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  const r = size / 2 - 2;
  ctx.beginPath();
  ctx.arc(size / 2, size / 2, r, 0, Math.PI * 2);
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.strokeStyle = stroke;
  ctx.lineWidth = 2;
  ctx.stroke();

  const fontSize = size * 0.52;
  ctx.font = `${fontSize}px "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(emoji, size / 2, size / 2);

  return canvas.toDataURL('image/png');
}

/** Render a rotated square (diamond) on a canvas and return its PNG data-URL. */
function diamondCanvas(size: number, fill: string, strokeColor: string): string {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  const c = size / 2;
  const r = size / 2 - 2;
  ctx.beginPath();
  ctx.moveTo(c, c - r);
  ctx.lineTo(c + r, c);
  ctx.lineTo(c, c + r);
  ctx.lineTo(c - r, c);
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.strokeStyle = strokeColor;
  ctx.lineWidth = 1.5;
  ctx.stroke();

  return canvas.toDataURL('image/png');
}

export interface EventIconCache {
  acledPin: string;
  gdacsGreen: string;
  gdacsOrange: string;
  gdacsRed: string;
  gdeltVerbalCoop: string;
  gdeltMaterialCoop: string;
  gdeltVerbalConflict: string;
  gdeltMaterialConflict: string;
  asamPiracy: string;
  liveuamapMarker: string;
}

let cachedEventIcons: EventIconCache | null = null;

/**
 * Build or return the cached event icon set.
 * Browser-only — calls into the canvas 2D API.
 */
export function getEventIcons(): EventIconCache {
  if (cachedEventIcons) return cachedEventIcons;

  cachedEventIcons = {
    // ACLED: solid red pin / circle
    acledPin:    circleCanvas(20, 'rgba(239,68,68,0.9)',  '#991b1b'),
    // GDACS: emoji circle tinted by alert level
    gdacsGreen:  emojiCircleCanvas(22, '⚠️', 'rgba(34,197,94,0.85)',  '#166534'),
    gdacsOrange: emojiCircleCanvas(22, '⚠️', 'rgba(249,115,22,0.90)', '#9a3412'),
    gdacsRed:    emojiCircleCanvas(22, '⚠️', 'rgba(239,68,68,0.92)',  '#991b1b'),
    // GDELT: small diamonds coloured by CAMEO QuadClass
    gdeltVerbalCoop:       diamondCanvas(16, 'rgba(34,197,94,0.9)',  '#166534'), // 1 green
    gdeltMaterialCoop:     diamondCanvas(16, 'rgba(20,184,166,0.9)', '#0f766e'), // 2 teal
    gdeltVerbalConflict:   diamondCanvas(16, 'rgba(245,158,11,0.92)','#92400e'), // 3 amber
    gdeltMaterialConflict: diamondCanvas(16, 'rgba(239,68,68,0.92)', '#991b1b'), // 4 red
    // ASAM: violet emoji circle with a skull-and-crossbones (maritime piracy)
    asamPiracy:  emojiCircleCanvas(22, '☠️', 'rgba(139,92,246,0.9)', '#5b21b6'),
    // Liveuamap: amber emoji circle with a newspaper (live open-source conflict news)
    liveuamapMarker: emojiCircleCanvas(22, '📰', 'rgba(245,158,11,0.92)', '#b45309'),
  };
  return cachedEventIcons;
}

/** Pick the GDACS icon key for a given alertLevel string. */
export function gdacsIconKey(alertLevel: string): keyof EventIconCache {
  switch (alertLevel.toLowerCase()) {
    case 'red':    return 'gdacsRed';
    case 'orange': return 'gdacsOrange';
    default:       return 'gdacsGreen';
  }
}

/** Pick the GDELT icon key for a given CAMEO QuadClass (1–4). */
export function gdeltIconKey(quadClass: number): keyof EventIconCache {
  switch (quadClass) {
    case 1:  return 'gdeltVerbalCoop';
    case 2:  return 'gdeltMaterialCoop';
    case 3:  return 'gdeltVerbalConflict';
    case 4:  return 'gdeltMaterialConflict';
    default: return 'gdeltVerbalConflict';
  }
}
