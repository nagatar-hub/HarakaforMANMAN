import sharp from 'sharp';

// Use the same postal artwork and 1240px coordinate system as the ASK template.
// Render only the heading, before any optional high-value borders are added.
export async function stampPostalIdentifier(image: Buffer) {
  const { width, height } = await sharp(image).metadata();
  if (!width || !height) throw new Error('郵送画像のサイズが取得できません');
  const stampHeight = Math.min(height, Math.ceil(width * 190 / 1240));
  const svg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${stampHeight}"
    viewBox="0 0 1240 190" preserveAspectRatio="xMinYMin meet"
    font-family="Noto Serif CJK JP, Yu Mincho, YuMincho, MS PMincho, serif">
    <g transform="translate(50 29) rotate(-5 89 72)">
      <rect x="1" y="1" width="147" height="147" rx="12" stroke="#ae261d" stroke-width="6" fill="#fff9ea"/>
      <rect x="9" y="9" width="131" height="131" rx="6" stroke="#ae261d" stroke-width="2" fill="none"/>
      <g fill="#ae261d" stroke="#ae261d" stroke-width="1.5" text-anchor="middle" font-size="60" font-weight="900">
        <text x="75" y="66">郵送</text><text x="75" y="128">買取</text>
      </g>
    </g>
  </svg>`);
  return sharp(image).composite([{ input: svg, top: 0, left: 0 }]).png().toBuffer();
}
