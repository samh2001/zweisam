/** Emoji-Auswahl im Chat: Liste je Gruppe und die meistbenutzten (je Person auf diesem Gerät gemerkt). */
const list = (s: string) => s.trim().split(/\s+/);

export const EMOJI_GROUPS: Array<{ key: string; label: string; tab: string; emojis: string[] }> = [
  {
    key: 'faces',
    label: 'Gesichter',
    tab: '😊',
    emojis: list(`😀 😃 😄 😁 😆 😅 🤣 😂 🙂 🙃 😉 😊 😇 🥰 😍 🤩 😘 😗 😚 😙 🥲 😋 😛 😜 🤪 😝 🤑 🤗 🤭 🤫 🤔 🫡 🤐 🤨 😐 😑 😶 😏 😒 🙄 😬 🤥 😌 😔 😪 🤤 😴 😷 🤒 🤕 🤢 🤮 🤧
      🥵 🥶 🥴 😵 🤯 🤠 🥳 🥸 😎 🤓 🧐 😕 🫤 😟 🙁 😮 😯 😲 😳 🥺 🥹 😦 😧 😨 😰 😥 😢 😭 😱 😖 😣 😞 😓 😩 😫 🥱 😤 😡 😠 🤬 😈 👿 💀 💩 🤡 👻 👽 🤖 😺 😸 😹 😻 😽 🙀 😿 😾 🙈 🙉 🙊`),
  },
  {
    key: 'love',
    label: 'Herzen',
    tab: '❤️',
    emojis: list(`❤️ 🧡 💛 💚 💙 💜 🤎 🖤 🤍 💕 💞 💓 💗 💖 💘 💝 💟 ❣️ 💔 ❤️‍🔥 ❤️‍🩹 💋 💌 💍 💐 🌹 💑 💏 👩‍❤️‍👨 👩‍❤️‍👩 👨‍❤️‍👨 🫶 ✨ 💯 💫 💥 💦 💤`),
  },
  {
    key: 'people',
    label: 'Hände & Menschen',
    tab: '👍',
    emojis: list(`👍 👎 👌 🤌 🤏 ✌️ 🤞 🫰 🤟 🤘 🤙 👈 👉 👆 👇 ☝️ 👋 🤚 🖐️ ✋ 🖖 👊 ✊ 🤛 🤜 👏 🙌 👐 🤲 🤝 🙏 💪 ✍️ 💅 🤳 👀 👅 👄 🧠 👶 🧒 👦 👧 👩 👨 👵 👴 🤷‍♀️ 🤷‍♂️ 🤦‍♀️ 🤦‍♂️ 🙋‍♀️ 🙋‍♂️ 🙅‍♀️ 🙅‍♂️ 🙆‍♀️ 🙆‍♂️
      💁‍♀️ 💁‍♂️ 💃 🕺 🏃‍♀️ 🏃‍♂️ 🚶‍♀️ 🚶‍♂️ 🧘‍♀️ 🧘‍♂️ 🛌 🛀 👨‍👩‍👧 👨‍👩‍👧‍👦 🦸‍♀️ 🦸‍♂️ 🧙‍♀️ 🧙‍♂️ 👸 🤴 🎅 🤶`),
  },
  {
    key: 'nature',
    label: 'Tiere & Natur',
    tab: '🐶',
    emojis: list(`🐶 🐱 🐭 🐹 🐰 🦊 🐻 🐼 🐨 🐯 🦁 🐮 🐷 🐸 🐵 🐔 🐧 🐦 🐤 🦆 🦉 🐴 🦄 🐝 🦋 🐌 🐞 🕷️ 🐢 🐍 🐙 🐠 🐬 🐳 🦈 🐘 🦒 🐑 🦔 🐿️ 🐾 🌵 🎄 🌲 🌳 🌴 🌱 🍀 🍁 🍂 🌷 🌸 🌻 🌼 🌞 🌙 ⭐ 🌟 ☀️ 🌤️ ⛅ 🌧️ ⛈️ 🌩️ ❄️ ⛄ 🔥 🌈 💧 🌊 🌍`),
  },
  {
    key: 'food',
    label: 'Essen & Trinken',
    tab: '🍕',
    emojis: list(`🍏 🍎 🍐 🍊 🍋 🍌 🍉 🍇 🍓 🫐 🍒 🍑 🥭 🍍 🥥 🥝 🍅 🥑 🍆 🥦 🥒 🌶️ 🌽 🥕 🥔 🧄 🧅 🍄 🥐 🍞 🥖 🥨 🧀 🥚 🍳 🥞 🧇 🥓 🥩 🍗 🌭 🍔 🍟 🍕 🥪 🌮 🌯 🥗 🍝 🍜 🍲 🍣 🍱 🍚 🍦 🍩 🍪 🎂 🍰 🧁 🍫 🍬 🍭 🍿 ☕ 🍵 🥤 🧋 🍺 🍻 🥂 🍷 🍸 🍹 🍾 🍴`),
  },
  {
    key: 'fun',
    label: 'Freizeit & Reisen',
    tab: '🎉',
    emojis: list(`🎉 🎊 🎈 🎁 🎀 🏆 🥇 🏅 ⚽ 🏀 🎾 🏐 🎱 🏓 🏸 🥊 ⛳ 🎣 🎿 🏂 🏋️ 🚴 🏊 🎮 🕹️ 🎲 🧩 ♟️ 🎯 🎳 🎭 🎨 🎬 🎤 🎧 🎸 🎹 🎵 🎶 📚 🚗 🚕 🚌 🚲 🛴 🏍️ 🚂 ✈️ 🚀 ⛵ 🚢 ⛺ 🏖️ 🏝️ 🏔️ 🎡 🎢 🏰 🏠 🏡 🏥 🏫 🗺️ 🧳`),
  },
  {
    key: 'things',
    label: 'Dinge & Zeichen',
    tab: '💡',
    emojis: list(`📱 💻 ⌚ 📷 🎥 📺 💡 🔦 🕯️ 🔋 🔌 💰 💶 💳 🧾 🛒 🛍️ 📦 ✉️ 📝 📌 📎 ✂️ 🔑 🔒 🔨 🔧 🧰 🧹 🧺 🧼 🧽 🗑️ 🚿 🛁 🚽 🛏️ 🛋️ 👕 👖 👗 👠 👟 🧦 🧢 👓 🕶️ ☂️ 💊 🩹 🌡️ ⏰ ⏳ 📅 ✅ ❌ ❗ ❓ ⁉️ ⚠️ 🚫 ♻️ ➕ ➖ ➡️ ⬅️ ⬆️ ⬇️ 🔴 🟠 🟡 🟢 🔵 🟣 🆗 🆘 🔔 🔕 💬 💭`),
  },
];

const START = ['❤️', '😂', '😘', '🥰', '👍', '😊', '🙏', '🎉'];
type Counts = Record<string, [n: number, last: number]>;
const keyOf = (uid: string) => `zw.emoji.${uid}`;

function read(uid: string): Counts {
  try {
    return (JSON.parse(localStorage.getItem(keyOf(uid)) ?? '{}') as Counts) || {};
  } catch {
    return {};
  }
}

/** Zeichen, wie man sie sieht (Emojis mit Hautton/Verbindung bleiben ganz) */
export function graphemes(s: string): string[] {
  return 'Segmenter' in Intl ? [...new Intl.Segmenter('de', { granularity: 'grapheme' }).segment(s)].map((x) => x.segment) : Array.from(s);
}

/** Beim Senden mitzählen – so zählen auch Emojis von der Handy-Tastatur */
export function countEmojis(uid: string, text: string) {
  const used = graphemes(text).filter((g) => /\p{Extended_Pictographic}/u.test(g));
  if (!used.length) return;
  const c = read(uid);
  for (const e of new Set(used)) c[e] = [(c[e]?.[0] ?? 0) + 1, Date.now()];
  // nur die wichtigsten behalten
  const top = Object.entries(c).sort((a, b) => b[1][0] - a[1][0] || b[1][1] - a[1][1]);
  try {
    localStorage.setItem(keyOf(uid), JSON.stringify(Object.fromEntries(top.slice(0, 80))));
  } catch {
    /* Speicher voll/gesperrt */
  }
}

/** Meistbenutzte zuerst, bei wenig Verlauf mit beliebten aufgefüllt */
export function topEmojis(uid: string, n = 16): string[] {
  const mine = Object.entries(read(uid))
    .sort((a, b) => b[1][0] - a[1][0] || b[1][1] - a[1][1])
    .map(([e]) => e);
  return [...new Set([...mine.slice(0, n), ...START])].slice(0, n);
}
