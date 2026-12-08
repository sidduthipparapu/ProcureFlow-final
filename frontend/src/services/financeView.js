// Protect spreadsheet users against formula injection in externally supplied fields.
export function csvCell(value){let s=String(value??'');if(typeof value==='string'&&/^[\s]*[=+\-@\t\r\n]/.test(s))s="'"+s;return '"'+s.replaceAll('"','""')+'"';}
export function csvText(headers,rows){return '\uFEFF'+[headers,...rows].map(r=>r.map(csvCell).join(',')).join('\r\n');}
export const rupees=paise=>Number((Number(paise||0)/100).toFixed(2));
