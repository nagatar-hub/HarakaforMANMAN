import sharp from 'sharp';

export async function stampPostalIdentifier(image: Buffer) {
  const metadata = await sharp(image).metadata();
  const width = Math.min(360, Math.max(180, Math.floor((metadata.width ?? 1200) * 0.24)));
  const height = Math.max(52, Math.round(width * 0.22));
  const svg = Buffer.from(`<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">
    <rect width="100%" height="100%" rx="12" fill="#9b1c1c"/>
    <text x="50%" y="66%" text-anchor="middle" font-family="Noto Sans CJK JP, Noto Sans JP, Meiryo, Yu Gothic, Arial, sans-serif" font-size="${Math.round(height * 0.48)}" font-weight="700" fill="white">郵送買取</text>
  </svg>`);
  return sharp(image).composite([{ input: svg, left: 24, top: 24 }]).png().toBuffer();
}
