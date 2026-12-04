export type MonikaMood =
  | "happy"
  | "sweet"
  | "blush"
  | "thinking"
  | "smug"
  | "surprised"
  | "sad"
  | "wink"
  | "intense";

export interface ExpressionLayers {
  eyes: string;
  brows: string;
  mouth: string;
  blush?: string;
  pose: "steepling" | "crossed" | "restpoint" | "down";
  canBlink: boolean;
}

export const MOOD_TO_LAYERS: Record<MonikaMood, ExpressionLayers> = {
  // 1hub - Classic happy closed-eye smile
  happy: {
    eyes: "eyes-closedhappy.png",
    brows: "brows-up.png",
    mouth: "mouth-big.png",
    pose: "steepling",
    canBlink: false,
  },
  // 1eua - Classic Just Monika warm smile
  sweet: {
    eyes: "eyes-normal.png",
    brows: "brows-up.png",
    mouth: "mouth-smile.png",
    pose: "steepling",
    canBlink: true,
  },
  // 3sub_bl - Sparkly eyes with blush
  blush: {
    eyes: "eyes-sparkle.png",
    brows: "brows-up.png",
    mouth: "mouth-smile.png",
    blush: "blush-lines.png",
    pose: "restpoint",
    canBlink: true,
  },
  // 2etc - Arms crossed, thinking
  thinking: {
    eyes: "eyes-normal.png",
    brows: "brows-think.png",
    mouth: "mouth-small.png",
    pose: "crossed",
    canBlink: true,
  },
  // 2tuu - Smug / playful confidence
  smug: {
    eyes: "eyes-smug.png",
    brows: "brows-up.png",
    mouth: "mouth-smirk.png",
    pose: "crossed",
    canBlink: true,
  },
  // 6wuo - Surprised gasp
  surprised: {
    eyes: "eyes-wide.png",
    brows: "brows-up.png",
    mouth: "mouth-gasp.png",
    pose: "down",
    canBlink: true,
  },
  // 6dkp - Sad / concerned
  sad: {
    eyes: "eyes-closedsad.png",
    brows: "brows-knit.png",
    mouth: "mouth-pout.png",
    pose: "down",
    canBlink: false,
  },
  // 3kua - Playful wink
  wink: {
    eyes: "eyes-winkleft.png",
    brows: "brows-up.png",
    mouth: "mouth-smile.png",
    blush: "blush-shade.png",
    pose: "restpoint",
    canBlink: false,
  },
  // 1cfw - Intense Act 3 stare
  intense: {
    eyes: "eyes-crazy.png",
    brows: "brows-furrowed.png",
    mouth: "mouth-wide.png",
    blush: "blush-shade.png",
    pose: "steepling",
    canBlink: false,
  },
};

export function parseMonikaResponse(raw: string): {
  mood: MonikaMood;
  text: string;
} {
  const match = raw.match(/^\s*\[mood:([a-z]+)\]\s*/i);
  if (match) {
    const candidate = match[1].toLowerCase() as MonikaMood;
    const text = raw.slice(match[0].length).trim();
    if (candidate in MOOD_TO_LAYERS) {
      return { mood: candidate, text };
    }
    return { mood: "sweet", text };
  }
  return { mood: "sweet", text: raw.trim() };
}
