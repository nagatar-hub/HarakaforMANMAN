import { createHash } from 'node:crypto';
import { COMPILATION_PART_BYTES, compilationPartPath, tokyoLayoutType, type Database, type PickupCompilation } from '@haraka/shared';
import type { SupabaseClient } from '@supabase/supabase-js';
import { HARAKA_IMAGES_BUCKET, downloadFromStorage, downloadTemplateAsset } from '../lib/asset-storage.js';
import { prepareTokyoRenderableCards } from '../lib/tokyo-renderable-cards.js';
import { PICKUP_VIDEO_CREDIT, renderPickupCompilation, type CompilationCard } from '../lib/store-pickup-video.js';
import { STORE_NAME } from '../lib/store.js';
import { verifyTokyoDelivery } from '../lib/tokyo-delivery.js';
import { COLOR, sendDiscordNotification } from '../lib/discord.js';

type Db = SupabaseClient<Database>;
export const INPUT_BUCKET = 'tokyo-pickup-compilation-inputs';
const hash = (b: Buffer) => createHash('sha256').update(b).digest('hex').slice(0, 16);

export function encodePickupInputs(cards: CompilationCard[]) {
  return Buffer.from(JSON.stringify({ back: cards[0]?.cardBack?.toString('base64'),
    faces: cards.map(card => ({ id: card.id, image: card.image.toString('base64') })) }));
}

export async function compilationFiles(cards: CompilationCard[], checkedAt: string, sourceDate: string) {
  const {video, cover, ...details} = await renderPickupCompilation(cards, checkedAt, sourceDate);
  const result: PickupCompilation = { ...details, videoFile: 'tiktok-' + hash(video) + '.mp4',
    coverFile: 'tiktok-' + hash(cover) + '.png', videoCredit: PICKUP_VIDEO_CREDIT };
  return { result, video, cover };
}

export async function runPickupCompilation(db: Db, editionId?: string, requestId?: string) {
  if (STORE_NAME !== 'manman-akihabara' || !editionId || !requestId) throw Error('東京満満のまとめ動画受付番号が必要です');
  const table = 'tokyo_store_pickup_edition';
  const {data: edition} = await db.from(table).update({compilation_status: 'running'})
    .eq('id', editionId).eq('store', STORE_NAME).eq('compilation_id', requestId).eq('compilation_status','queued')
    .select('run_id,checked_at,manifest,reference_prices').maybeSingle().throwOnError();
  if (!edition) return; // Another task claimed this request, or it was superseded.
  const receipt = edition.manifest.delivery as {sheetsFailed:boolean} | undefined;
  const automatic = receipt && process.env.TOKYO_DELIVERY_RUN_ID === edition.run_id;
  try {
    const {pages, sourceDate, compilationInputs} = edition.manifest;
    if (!Array.isArray(pages) || !pages.length || typeof sourceDate !== 'string') throw Error('掲載中の表がありません');
    const cards: CompilationCard[] = [];
    for (const [index,page] of pages.entries()) {
      if (!Array.isArray(page.ids) || !page.ids.length) throw Error('掲載商品の記録がありません');
      const ids: string[] = page.ids;
      const images = new Map<string, Buffer>();
      let cardBack: Buffer | undefined;
      if (compilationInputs === true) {
        const input = JSON.parse((await downloadFromStorage(db, editionId+'/'+index+'.json', INPUT_BUCKET)).toString());
        if (input.back) cardBack = Buffer.from(input.back, 'base64');
        for (const face of input.faces) images.set(face.id, Buffer.from(face.image,'base64'));
      } else {
        // Editions published before the feature have no frozen media; recover their published membership and prices.
        if (page.franchise !== 'Pokemon') {
          const {data: layouts} = await db.from('layout_template').select('slug,total_slots,priority,card_back_storage_path')
            .eq('store',STORE_NAME).eq('kind','store').eq('is_active',true).eq('franchise',page.franchise)
            .gte('total_slots',ids.length).order('total_slots').order('priority',{ascending:false,nullsFirst:false}).throwOnError();
          const layout = layouts.find(row => tokyoLayoutType(row.slug) === (page.grade === 'BOX' ? 'BOX' : 'PSA10'));
          if (!layout) throw Error('作品別の店頭テンプレートが見つかりません');
          const {data:profile} = await db.from('asset_profile').select('card_back_image')
            .eq('store',STORE_NAME).eq('franchise',page.franchise).single().throwOnError();
          cardBack = await downloadTemplateAsset({supabase:db,storagePath:layout.card_back_storage_path,driveId:profile.card_back_image,accessToken:''});
        }
        const rows = await db.from('prepared_card').select('*').eq('run_id',edition.run_id).in('id',ids).throwOnError();
        const prepared = await prepareTokyoRenderableCards(rows.data);
        for (const [id,image] of prepared.buffers) images.set(id,image);
      }
      for (const id of ids) {
        const quote = edition.reference_prices[id] as {price: number; reference: number} | undefined;
        const image = images.get(id);
        if (!quote || !image) throw Error('掲載商品の画像または価格を取得できません: '+id);
        cards.push({id, image, price: quote.price, reference: quote.reference, cardBack});
      }
    }
    const {result,video,cover} = await compilationFiles(cards,edition.checked_at,sourceDate);
    const expected = [...cards].sort((a,b) => a.price - b.price);
    if (!video.length || !cover.length || result.cardIds.length !== expected.length ||
        expected.some((card, i) => result.cardIds[i] !== card.id) ||
        result.highestCardId !== expected.at(-1)?.id || result.highestPrice !== expected.at(-1)?.price) {
      throw Error('まとめ動画の対象商品・価格順を確認できません');
    }
    const bucket = db.storage.from(HARAKA_IMAGES_BUCKET);
    const prefix = 'stores/' + STORE_NAME + '/store-pickups/' + editionId + '/';
    const upload = async (key: string, bytes: Buffer, contentType: string) => {
      const {error} = await bucket.upload(key, bytes, { contentType, upsert: true });
      if (error) throw error;
    };
    await upload(prefix + result.coverFile, cover, 'image/png');
    if (video.length <= COMPILATION_PART_BYTES) {
      await upload(prefix + result.videoFile, video, 'video/mp4');
    } else {
      // Keep the encoded bytes intact. Publish the manifest only after the last part is durable.
      for (let offset = 0; offset < video.length; offset += COMPILATION_PART_BYTES) {
        const key = compilationPartPath(prefix + result.videoFile, offset / COMPILATION_PART_BYTES);
        await upload(key, video.subarray(offset, offset + COMPILATION_PART_BYTES), 'application/octet-stream');
      }
      result.videoStorage = { bytes: video.length, partSize: COMPILATION_PART_BYTES };
    }
    const {data: published} = await db.from(table).update({tiktok:result, compilation_status:'ready'}).eq('id',editionId)
      .eq('compilation_id',requestId).eq('compilation_status','running').select('id').maybeSingle().throwOnError();
    if (!published) return; // A newer compilation request superseded this one.
    console.log('[pickup-compilation] published', editionId, cards.length, result.videoFile);
  } catch (error) {
    try {
      await db.from(table).update({compilation_status:'failed'}).eq('id',editionId)
        .eq('compilation_id',requestId).eq('compilation_status','running').throwOnError();
    } finally {
      if (automatic) await verifyTokyoDelivery(db, edition.run_id, editionId, requestId);
    }
    throw error;
  }
  if (automatic) {
    const result = await verifyTokyoDelivery(db, edition.run_id, editionId, requestId);
    if (result?.status === 'ready' && !receipt.sheetsFailed) await sendDiscordNotification({
      title: '🟢 東京満満の買取表・動画が完成しました',
      description: '店頭・郵送の対象表とピックアップ画像、対象の個別動画、まとめ動画の保存を確認しました。',
      color: COLOR.SUCCESS,
    });
  }
}
