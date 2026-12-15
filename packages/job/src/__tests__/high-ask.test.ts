import { matchesAsk, attachAsk } from '../lib/high-ask';
const item = { id:91396,name:'ポンチョを着たピカチュウ',code:'230/XY-P',sources:['kecak:match'],aliases:['ポンチョを着たピカチュウ'] };
const card = { franchise:'Pokemon',grade:'PSA10',card_name:item.name,list_no:item.code };
test('suppress only confirmed PSA10 prints and never suppress without published ASK',()=>{
  expect(matchesAsk([item],card)).toBe(true);
  expect(matchesAsk([],card)).toBe(false);
  for (const x of [{list_no:'231/XY-P'},{card_name:'ピカチュウ'},{grade:'BOX'},{franchise:'ONE PIECE'}])
    expect(matchesAsk([item],{...card,...x})).toBe(false);
  expect(matchesAsk([item],{franchise:'Pokemon',productType:'PSA10',sourceId:'kecak:match'})).toBe(true);
});
test('previous dates never consume the current ASK catalog',async()=>{
  expect(await attachAsk({} as never,'oripark','old','2024-01-01',async()=>['',''])).toEqual([]);
});
