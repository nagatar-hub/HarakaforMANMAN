import { checkerQuotes, fetchStorePickupQuotes, indexStoreQuotes, isRecentQuote, type StoreQuote } from '../lib/store-pickup-quotes';
import * as checker from '../lib/kaitori-checker-shops';
import * as secrets from '../lib/secret-manager';

const checked = '2026-12-09T16:00:00Z'; // 12/10 01:00 JST
const card = {franchise:'Pokemon', grade:'PSA10', card_name:'ピカチュウ', list_no:'229/BW-P'};
const quote: StoreQuote = {franchise:'Pokemon', grade:'PSA10', name:'ピカチュウ', number:'229/BW-P', outlet:'checker/11', product:'1',
  price:8000, updatedAt:'2026-12-09T00:00:00+09:00', source:'checker'};

describe('店頭ピックアップの比較価格取得', () => {
  const product = {
    product_id: 10, category_id: 1, condition_id: 1, name: 'ピカチュウ', model_number: '229/BW-P',
    buy_price: 8000, ask_flag: 0, price_updated_at: '2026-12-09 12:00:00',
  };
  function mockOfficialBoards() {
    jest.spyOn(secrets, 'getSecret').mockResolvedValue('test');
    return jest.spyOn(global, 'fetch').mockImplementation(async input => {
      const url = new URL(String(input));
      if (url.hostname === 'toreca-birth.com') return Response.json(url.pathname.endsWith('titles') ? [] : {products: []});
      if (url.hostname !== 'bluerocket-kaitori.xvps.jp') throw Error('対象外の取得先: ' + url.hostname);
      return Response.json({storeId: url.searchParams.get('store'), businessDate: '2026-12-10', items: []});
    });
  }
  afterEach(() => jest.restoreAllMocks());
  test('ウサギの公式サイト・チェッカーを取得せず、他店の比較は維持する', async () => {
    const requests = mockOfficialBoards();
    const shops = jest.spyOn(checker, 'fetchCheckerShopPayload').mockImplementation(async id => ({
      id, name: '参考店', store_buy: 1, products: id === 22 ? [product] : [],
    }));
    const {quotes} = await fetchStorePickupQuotes();
    expect(shops.mock.calls.map(([id]) => id)).not.toContain(71);
    expect(requests.mock.calls.map(([url]) => new URL(String(url)).hostname).sort()).toEqual([
      ...Array(3).fill('bluerocket-kaitori.xvps.jp'), 'toreca-birth.com', 'toreca-birth.com',
    ]);
    const lookup = indexStoreQuotes(quotes, checked);
    expect(lookup(card).map(q => q.price)).toEqual([8000]);
    expect(lookup({...card, list_no: '999/999'})).toEqual([]);
  });

  test('旧公式データ、神楽坂本店の店舗ID、別IDの同店名からもウサギの価格を採用しない', () => {
    const old = {...quote, outlet: 'usagi', official: true, price: 10000};
    const kagurazaka = {...quote, outlet: 'checker/71', price: 11000};
    expect(indexStoreQuotes([old, kagurazaka, quote], checked)(card)).toEqual([quote]);
    expect(indexStoreQuotes([old, kagurazaka], checked)(card)).toEqual([]);
    for (const [id, name] of [[71, '名称変更'], [22, 'ウサギカードサロン 神楽坂本店'], [22, 'Usagi Card Salon']] as const) {
      expect(checkerQuotes(id, {id, name, store_buy: 1, products: [product]})).toEqual([]);
    }
  });

  test('買取チェッカー本体の障害は引き続き検知する', async () => {
    mockOfficialBoards();
    jest.spyOn(checker, 'fetchCheckerShopPayload').mockRejectedValue(Error('checker unavailable'));
    await expect(fetchStorePickupQuotes()).rejects.toThrow('checker unavailable');
  });
});

test('JSTの前日0時から確認時刻までに更新された価格のみを使用', () => {
  expect(isRecentQuote(quote.updatedAt, checked)).toBe(true);
  expect(isRecentQuote('2026-12-08T23:59:59+09:00', checked)).toBe(false);
  expect(isRecentQuote('2026-12-10T01:00:01+09:00', checked)).toBe(false);
  expect(isRecentQuote('2026-12-09', checked)).toBe(false);
  expect(isRecentQuote('2026-02-30T09:00:00+09:00', '2026-03-02T12:00:00+09:00')).toBe(false);
  expect(indexStoreQuotes([{ ...quote, updatedAt: '2026-12-10T01:00:01+09:00' }], checked)(card)).toEqual([]);
});
test('取得した各店の単独商品を高値順に照合し、同名別型番・別版・別状態を除外', () => {
  const lookup = indexStoreQuotes([quote, {...quote, outlet:'checker/21', price:9500},
    {...quote, number:'100/020', price:30000}, {...quote, variant:'英語', price:40000}, {...quote, grade:'BOX', price:50000}], checked);
  expect(lookup(card).map(q=>q.price)).toEqual([9500,8000]);
  expect(indexStoreQuotes([quote,{...quote,product:'2'}],checked)(card)).toEqual([]);
});
test('公式表の営業日だけでは価格の更新日を証明できず、受付終了は掲載しない', () => {
  const official = {...quote, outlet:'checker/11', product:'blue-id', official:true, boardDateOnly:true};
  expect(indexStoreQuotes([official],checked)(card)).toEqual([]);
  expect(indexStoreQuotes([quote,official],checked)(card)).toHaveLength(1);
  expect(indexStoreQuotes([quote,{...official, price:0}],checked)(card)).toEqual([]);
  expect(indexStoreQuotes([quote,{...official, price:9000}],checked)(card)).toEqual([]);
  expect(indexStoreQuotes([quote,{...quote,price:9000},official],checked)(card)).toEqual([]);
});
test('郵送・ASK・別版を店頭価格に混ぜない', () => {
  const r = {product_id:'10', category_id:'1', condition_id:'1', edition_id:null, name:'ピカチュウ', model_number:'229/BW-P', buy_price:'10000',ask_flag:'1',price_updated_at:'2026-12-09 12:00:00'};
  const parsed = checkerQuotes(11,{id:'11',name:'Blue Rocket',store_buy:'1',products:[r,{...r,edition_id:'5'}]});
  expect(parsed.map(q => [q.price, q.editionId])).toEqual([[0, 0], [0, 5]]);
  expect(()=>checkerQuotes(11,{id:'11',store_buy:'0',products:[r]})).toThrow();
});

test('東京満満の店頭47、移転後の同じ店名、郵送40を除きオリパーク店頭38を含む', () => {
  const product = { product_id: 10, category_id: 1, condition_id: 1, name: 'ピカチュウ', model_number: '229/BW-P',
    buy_price: 10000, ask_flag: 0, price_updated_at: '2026-12-09 12:00:00' };
  const board = (id: number, name: string, store_buy = 1) => ({ id, name, store_buy, products: [product] });
  expect(checkerQuotes(47, board(47, '名称変更'))).toEqual([]);
  expect(checkerQuotes(38, board(38, 'トレカ満満 秋葉原'))).toEqual([]);
  expect(indexStoreQuotes([{ ...quote, outlet: 'checker/47' }], checked)(card)).toEqual([]);
  expect(() => checkerQuotes(40, board(40, 'オリパーク郵送買取', 0))).toThrow('店頭区分');
  expect(() => checkerQuotes(38, board(47, 'トレカ満満 秋葉原'))).toThrow('店頭区分');
  expect(indexStoreQuotes(checkerQuotes(38, board(38, 'オリパーク秋葉原店')), checked)(card)).toMatchObject([{ outlet: 'checker/38', price: 10000 }]);
});

test('東京スナップショットの版・条件・商品IDを全店舗で照合し、混同や不整合時に名前で代用しない', () => {
  const origin = { source: 'blue_rocket', id: '137:1:5', sourceProductId: 137, conditionId: 1 };
  const first = { ...quote, product: '137', editionId: 5 };
  const otherBranch = { ...first, outlet: 'checker/73', price: 11000 };
  const lookup = indexStoreQuotes([first, otherBranch, {...first, editionId: 0}, {...first, product: '999', price: 20000}], checked);
  expect(lookup({ ...card, origins: [origin] })).toEqual([otherBranch, first]);
  expect(lookup({ ...card, origins: [{ ...origin, conditionId: 2 }] })).toEqual([]);
  expect(lookup({ ...card, origins: [{ ...origin, sourceProductId: 999 }] })).toEqual([]);
  expect(lookup({ ...card, origins: [origin, { ...origin, id: '999:1:5', sourceProductId: 999 }] })).toEqual([]);
  expect(lookup({ ...card, excel_product_id: '8f90369f-4917-45e0-a38f-7fb843a9cb53', origins: [origin] })).toEqual([]);
  expect(lookup(card)).toEqual([{ ...first, editionId: 0 }]);
});

test('東京で未開封BOXと表記された商品と同じBOXだけを照合し、登録済み別版のIDを利用する', () => {
  const box = { ...card, grade: '未開封BOX', card_name: 'テラスタルフェスex', list_no: null };
  const plain = { ...quote, grade: 'BOX', name: '[1BOX]ハイクラスパック「テラスタルフェスex」', product: '700', number: '' };
  const firstEdition = { ...plain, editionId: 2, price: 13000 };
  const lookup = indexStoreQuotes([plain, firstEdition, {...plain, name: 'テラスタルフェスex カートン'}], checked);
  expect(lookup(box)).toEqual([plain]);
  expect(lookup({ ...box, card_name: 'テラスタルフェスex [初版]', origins: [
    { source: 'blue_rocket', id: '700:2:2', sourceProductId: 700, conditionId: 2 },
  ] })).toEqual([firstEdition]);
});

test('KECAK注文行を持たない東京商品でもスナップショットで照合済みのKECAK商品IDを参照する', () => {
  const own = { ...card, franchise: 'ONE PIECE', card_name: 'サボ', list_no: 'OP04-083-M',
    origins: [{source: 'kecak', id: '8f90369f-4917-45e0-a38f-7fb843a9cb53'}] };
  const manga = { ...quote, franchise: 'ONE PIECE' as const, name: 'サボ', number: 'OP04-083', product: '27462', variant: '漫画背景' };
  expect(indexStoreQuotes([manga, { ...manga, product: '30187' }], checked)(own)).toEqual([manga]);
});

test('別々の店舗の同名同型番でも異なるChecker商品IDなら、未照合の商品を比較に使わない', () => {
  expect(indexStoreQuotes([quote, { ...quote, outlet: 'checker/38', product: '2' }], checked)(card)).toEqual([]);
});

test('時差付きの同じ更新時刻の異なる額を除外し、閉鎖・ASKの前の価格に戻らない', () => {
  const same = { ...quote, updatedAt: '2026-12-08T15:00:00Z', price: 9600 };
  expect(indexStoreQuotes([quote, same], checked)(card)).toEqual([]);
  expect(indexStoreQuotes([quote, {...quote, updatedAt:'2026-12-09T12:00:00+09:00',price:0}], checked)(card)).toEqual([]);
});

test('版の語順と区切りは吸収し、欠けた版情報や言語違いは除く', () => {
  const own = {...card, card_name:'エーフィex（SAR仕様／30th）', list_no:'043/040'};
  const base = {...quote, name:'エーフィex', number:'043/040'};
  const quotes = ['30th SAR仕様','SAR仕様','30th SAR仕様 英語','30th SAR仕様 復刻版',''].map(
    (variant,i) => ({...base, product:String(i), variant}));
  expect(indexStoreQuotes(quotes,checked)(own).map(q=>q.variant)).toEqual(['30th SAR仕様']);
});

test('オーダーリストで指定されたミラーには通常版や別のミラーの金額を使わない', () => {
  const lookup = indexStoreQuotes(['マスターボールミラー','モンスターボールミラー',''].map(
    (variant,i) => ({...quote, product:String(i), variant})), checked);
  expect(lookup({...card,rarity:'マスターボールミラー'}).map(q=>q.product)).toEqual(['0']);
});

test('KECAKとチェッカーの確認済み商品IDの組だけで漫画版と同型番の別柄を区別', () => {
  const own = {...card, franchise:'ONE PIECE', card_name:'サボ', list_no:'OP04-083-M',
    excel_product_id:'8f90369f-4917-45e0-a38f-7fb843a9cb53'};
  const manga: StoreQuote = {...quote, franchise:'ONE PIECE', name:'サボ', number:'OP04-083',
    product:'27462', variant:'パラレル/漫画背景/漫画絵/左下ロゴ無'};
  const lookup = indexStoreQuotes([manga, {...manga, product:'30187', variant:'コンパス背景/漫画絵'},
    {...manga, number:'OP04-082', outlet:'checker/21'}, {...manga, grade:'BOX'},
    {...manga, official:true, outlet:'checker/4'}, {...manga, outlet:'usagi'},
    {...manga, outlet:'checker/2', updatedAt:'2026-12-07T10:00:00Z'},
    {...manga, outlet:'checker/3', variant:'未開封'}],checked);
  expect(lookup(own)).toEqual([manga]);
  expect(lookup({...own, excel_product_id:null})).toEqual([]);
  expect(lookup({...own, list_no:'OP04-083-P', excel_product_id:null})).toEqual([]);
  expect(lookup({...own, franchise:'Pokemon'})).toEqual([]);
});

test('遊戯王の旧型番の区切りを吸収し、別番号と別言語を区別', () => {
  const own = {...card, franchise:'YU-GI-OH!', card_name:'青眼の白龍', list_no:'LB01'};
  const jp: StoreQuote = {...quote, franchise:'YU-GI-OH!', name:own.card_name, number:'LB-01'};
  expect(indexStoreQuotes([jp,{...jp,number:'LB-02'},{...jp,number:'LB-EN01'}],checked)(own)).toEqual([jp]);
});

test('版を省略した店舗公式名は同じ店舗の確認済み商品の価格で裏付ける', () => {
  const own = {...card, card_name:'たしぎ', franchise:'ONE PIECE', list_no:'EB03-018',
    excel_product_id:'55e542d3-e062-40c0-a827-2b05933b2c89'};
  const api: StoreQuote = {...quote, franchise:'ONE PIECE', name:'たしぎ', number:'EB03-018', product:'27661', variant:'タロット柄'};
  const official = {...api, official:true, product:'official-id', variant:''};
  expect(indexStoreQuotes([official],checked)(own)).toEqual([]);
  expect(indexStoreQuotes([official,api],checked)(own)).toHaveLength(1);
  expect(indexStoreQuotes([official,{...api,product:'12345'}],checked)(own)).toEqual([]);
  expect(indexStoreQuotes([official,{...api,outlet:'checker/51'}],checked)(own)).toEqual([{...api,outlet:'checker/51'}]);
});
