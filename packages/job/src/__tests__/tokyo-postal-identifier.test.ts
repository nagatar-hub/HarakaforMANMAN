import sharp from 'sharp';
import { stampPostalIdentifier } from '../lib/tokyo-postal-identifier';

test.each([1240,620])('郵送マークが指定領域内に収まり商品・既存ロゴ・フッターを保持する (%i)',async width=>{
  const height = width * 1760 / 1240;
  const image = await sharp({create:{width,height,channels:3,background:'#ffffee'}}).png().toBuffer();
  const result = await stampPostalIdentifier(image);
  const pixels = (buf:Buffer)=>sharp(buf).removeAlpha().raw().toBuffer();
  const [a,b] = await Promise.all([pixels(image),pixels(result)]);
  expect(b.length).toBe(a.length);
  const left = 35*width/1240, right = 215*width/1240;
  let changed=0;
  for(let i=0;i<a.length;i++){
    if(a[i]===b[i]) continue;
    const x=Math.floor(i/3)%width, y=Math.floor(i/(width*3));
    if(x<left||x>right||y>190*width/1240)throw Error('outside postal mark: '+x+','+y);
    changed++;
  }
  expect(changed).toBeGreaterThan(2500);
});
