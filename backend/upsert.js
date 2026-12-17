'use strict';

// Only schema constants are accepted here. Values always travel as bound parameters.
module.exports = function upsert(db, table, primary, fields) {
  const quote = name => {
    if(!/^[a-z_]+$/.test(name)) throw new Error('Invalid SQL identifier');
    return '"'+name+'"';
  };
  const names=[primary,...fields].map(quote);
  const insert='INSERT INTO '+quote(table)+' ('+names.join(',')+') VALUES ('+names.map(()=>'?').join(',')+')';
  const mysql = db.dialect === 'mysql';
  const action=mysql?' AS incoming ON DUPLICATE KEY UPDATE ':' ON CONFLICT ('+quote(primary)+') DO UPDATE SET ';
  const update=fields.map(quote).map(field=>field+' = '+(mysql?'incoming.':'excluded.')+field);
  return db.prepare(insert+action+update.join(','));
};
