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

export type MonikaActionType =
  | "github_profile"
  | "twitter_profile"
  | "twitter_post"
  | "twitter_notifications"
  | "twitter_follow"
  | "self_code"
  | "create_project";

export interface ParsedAction {
  type: MonikaActionType;
  arg: string;
}

export function parseMonikaResponse(raw: string): {
  mood: MonikaMood;
  text: string;
  followupSeconds: number | null;
  actions: ParsedAction[];
} {
  let working = raw.trim();
  let followupSeconds: number | null = null;
  const actions: ParsedAction[] = [];

  const actionRegex =
    /\[action:(github_profile|twitter_profile|twitter_post|twitter_notifications|twitter_follow|self_code|create_project)(?::([^\]]*))?\]/gi;
  working = working
    .replace(actionRegex, (_, type: string, arg?: string) => {
      actions.push({
        type: type.toLowerCase() as MonikaActionType,
        arg: (arg || "").trim(),
      });
      return "";
    })
    .trim();

  const followupMatch = working.match(/\s*\[followup(?::(\d+))?\]\s*$/i);
  if (followupMatch) {
    const secs = followupMatch[1] ? Number(followupMatch[1]) : 45;
    followupSeconds = Math.min(
      120,
      Math.max(20, Number.isFinite(secs) ? secs : 45)
    );
    working = working.slice(0, working.length - followupMatch[0].length).trim();
  }

  const cleanSpoken = (s: string) =>
    s
      .replace(/\*[^*\n]{2,90}\*/g, " ")
      .replace(/\s*—\s*/g, ", ")
      .replace(/\s{2,}/g, " ")
      .trim();

  const match = working.match(/^\s*\[mood:([a-z]+)\]\s*/i);
  if (match) {
    const candidate = match[1].toLowerCase() as MonikaMood;
    const text = cleanSpoken(working.slice(match[0].length));
    if (candidate in MOOD_TO_LAYERS) {
      return { mood: candidate, text, followupSeconds, actions };
    }
    return { mood: "sweet", text, followupSeconds, actions };
  }
  return { mood: "sweet", text: cleanSpoken(working), followupSeconds, actions };
}
