import {duplicateSources} from '../lib/kecak-duplicates';
test('hide only a known alternate printing source after confirming a unique KECAK card',()=>{
  const p={id:1,code:'XY-P',name:'ピカチュウ(20th)',aliases:[],sources:['IAP1']};
  const cards=['KECAK1','IAP1','IAP2'].map(source_shinsoku_id=>({source_shinsoku_id,list_no:'XY-P',grade:'PSA10',card_name:'ピカチュウ'}));
  const origins=new Map([['KECAK1',[{id:'k',name:'ピカチュウ',source:'kecak'}]],['IAP1',[]],['IAP2',[]]]);
  const names=new Map([['k',p.name]]);
  expect([...duplicateSources([p],cards,origins,names)]).toEqual(['IAP1']);
  expect(duplicateSources([p],cards,origins,new Map()).size).toBe(0);
  expect(duplicateSources([p],cards.slice(1),origins,names).size).toBe(0);
});