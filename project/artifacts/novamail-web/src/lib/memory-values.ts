// Only compare unambiguous single amounts in the same currency/unit.
function amount(raw:string){
  const text=raw.toLowerCase().replace(/[٠-٩]/g,c=>String(c.charCodeAt(0)-1632))
    .replace(/[۰-۹]/g,c=>String(c.charCodeAt(0)-1776)).replace(/٫/g,".").replace(/٬/g,",");
  const values=text.match(/[-+]?\d+(?:[.,]\d+)*/g);
  if(values?.length!==1 || /\d\s*[%٪]/.test(text))return;
  let token=values[0];
  if(/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(token))token=token.replace(/,/g,"");
  else if(/^\d+,\d{1,2}$/.test(token))token=token.replace(",",".");
  if(!/^\d+(?:\.\d{1,2})?$/.test(token))return;
  const units=[
    /\$|\busd\b|دولار/,/€|\beur\b|يورو/,/£|\bgbp\b/,/\bsar\b|ريال سعودي/,/\byer\b|ريال يمني/,
    /\baed\b|درهم إماراتي/,/\bdays?\b|يوم|أيام|ايام|\bjours?\b|\bdías?\b|\btage?\b|天|日間|일간|दिन|دن/,
    /\bweeks?\b|أسابيع|أسبوع/,/\bmonths?\b|شهر|أشهر/,/\byears?\b|سنوات|سنة|عام/,
    /\bhours?\b|ساعة|ساعات/,/₹|\binr\b/,/\btry\b|₺/,/\bkrw\b|₩/,/\brub\b|₽/
  ];
  const hits=units.map((re,i)=>re.test(text)?i:-1).filter(i=>i>=0);
  if(hits.length!==1 || /\b(?:cad|aud|hkd|sgd|nzd|brl)\b|(?:ca|a|hk|sg|nz|r)\$/i.test(text))return;
  return {value:Number(token),unit:hits[0]};
}
export function changeRatio(oldText:string,newText:string){
  const a=amount(oldText),b=amount(newText);
  if(!a || !b || a.unit!==b.unit || !a.value)return null;
  const result=(b.value-a.value)/a.value;
  return Number.isFinite(result)?result:null;
}
