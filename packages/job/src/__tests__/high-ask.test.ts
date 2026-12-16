import { matchesAsk, attachAsk, validateAsk } from '../lib/high-ask';
const item = { id:91396,name:'ポンチョを着たピカチュウ',code:'230/XY-P',sources:['kecak:match'],aliases:['ポンチョを着たピカチュウ'] };
const card = { franchise:'Pokemon',grade:'PSA10',card_name:item.name,list_no:item.code };
test('both channels must exactly match the filtered ASK products, including zero',()=>{
  const page={kind:'store',card_ids:['ask:91396'],status:'generated',image_url:'img'};
  const batch={runId:'run',importId:'import',products:[item],pages:[page,{...page,kind:'postal'}]};
  expect(()=>validateAsk(batch)).not.toThrow();
  expect(()=>validateAsk({...batch,products:[],pages:[]})).not.toThrow();
  expect(()=>validateAsk({...batch,products:[]})).toThrow();
  expect(()=>validateAsk({...batch,pages:[page]})).toThrow();
  expect(()=>validateAsk({...batch,products:[item,item]})).toThrow();
});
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
