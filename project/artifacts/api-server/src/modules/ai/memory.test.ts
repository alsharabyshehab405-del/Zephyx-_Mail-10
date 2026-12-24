import { describe, expect, it } from "vitest";
import { prepareMemory, parseMemory } from "./memory-core.js";
const input={locale:"ar",consentGranted:true,sources:[
  {role:"sent",date:"2026-01-01T00:00:00.000Z",text:"السعر 500 دولار. متى التسليم؟"},
  {role:"received",date:"2026-02-01T00:00:00.000Z",text:"السعر 650 دولار. التسليم الجمعة"},
]};
const sources=prepareMemory(input).sources;
const change={kind:"change",title:"تغيّر السعر",source:0,quote:"500 دولار",second:1,proof:"650 دولار"};
const parse=(...items:unknown[])=>parseMemory(JSON.stringify({items}),sources);
describe("Zephyx Memory",()=>{
  it("requires explicit consent",()=>{expect(()=>prepareMemory({...input,consentGranted:1})).toThrow();});
  it("rejects unsupported locales",()=>{expect(()=>prepareMemory({...input,locale:"zz"})).toThrow();});
  it("limits individual source size",()=>{expect(()=>prepareMemory({...input,sources:[{role:"sent",text:"a".repeat(12001)}]})).toThrow();});
  it("limits combined size",()=>{expect(()=>prepareMemory({...input,sources:Array(3).fill({role:"sent",text:"a".repeat(9000)})})).toThrow();});
  it("limits number of sources",()=>{expect(()=>prepareMemory({...input,sources:Array(11).fill(input.sources[0])})).toThrow();});
  it("removes addresses, URLs, secrets and files",()=>{
    const safe=prepareMemory({...input,question:"https://example.com",sources:[{role:"draft",text:"رمز التحقق 456712 hello@example.org",attachments:["private.pdf"]}]});
    expect(safe.sources[0].text).toBe("[•••] [redacted-email]");
    expect(safe.question).toBe("[URL]");
    expect(JSON.stringify(safe).includes("private.pdf")).toBe(false);
  });
  it("accepts two corroborating citations",()=>{expect(parse(change)[0].next?.index).toBe(1);});
  it("rejects a fabricated price",()=>{expect(()=>parse({...change,proof:"900 دولار"})).toThrow();});
  it("rejects reversed chronology",()=>{expect(()=>parse({...change,source:1,quote:change.proof,second:0,proof:change.quote})).toThrow();});
  it("rejects single-source changes",()=>{expect(()=>parse({...change,second:0,proof:change.quote})).toThrow();});
  it("requires evidence for an answer",()=>{expect(()=>parse({...change,kind:"answered",second:undefined})).toThrow();});
  it("allows partially resolved conversations",()=>{
    expect(parse({...change,kind:"answered",quote:"متى التسليم؟",proof:"التسليم الجمعة"},
      {kind:"pending",title:"السعر؟",source:0,quote:"السعر"}).length).toBe(2);
  });
  it("distinguishes promise owners",()=>{
    expect(parse({...change,kind:"mine"},{...change,kind:"theirs",source:1,quote:"التسليم الجمعة"}).length).toBe(2);
    expect(()=>parse({...change,kind:"mine",source:1,quote:"الجمعة"})).toThrow();
  });
  it("does not treat drafts as promises",()=>{
    expect(()=>parseMemory(JSON.stringify({items:[{...change,kind:"mine"}]}),[{...sources[0],role:"draft"}])).toThrow();
  });
  it("rejects an invalid meeting window",()=>{
    expect(()=>parseMemory(JSON.stringify({items:[{...change,kind:"meeting",due:"2026-12-01T09:00:00Z",end:"2026-12-01T08:00:00Z"}]}),[{...sources[0],role:"draft"}])).toThrow();
  });
  it("rejects malformed model output",()=>{expect(()=>parseMemory("not json",sources)).toThrow();});
  it("ignores model-suggested actions",()=>{expect(JSON.stringify(parse({...change,send:"do-not-send"})).includes("do-not-send")).toBe(false);});
});

describe("Fulfilment evidence",()=>{
  const rows=prepareMemory({...input,sources:[
    {...input.sources[0],text:"I will send the signed proposal."},
    {...input.sources[1],text:"I received your signed proposal."},
  ]}).sources;
  const finished={kind:"fulfilled",source:0,quote:rows[0].text,second:1,proof:rows[1].text,title:"Proposal received"};
  const report=JSON.stringify({items:[finished]});
  it("accepts two dated citations",()=>{expect(parseMemory(report,rows)[0].kind).toBe("fulfilled");});
  it("does not trust an unsent draft",()=>{expect(()=>parseMemory(report,[rows[0],{...rows[1],role:"draft"}])).toThrow();});
  it("requires evidence after the promise",()=>{expect(()=>parseMemory(report,[rows[0],{...rows[1],date:rows[0].date}])).toThrow();});
  it("does not accept repeated identical promises",()=>{
    expect(()=>parseMemory(JSON.stringify({items:[{...finished,proof:finished.quote}]}),[rows[0],{...rows[1],text:rows[0].text}])).toThrow();
  });
  it("rejects a fabricated receipt",()=>{expect(()=>parseMemory(JSON.stringify({items:[{...finished,proof:"Paid"}]}),rows)).toThrow();});
});
