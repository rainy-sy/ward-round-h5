'use strict';

// Scenarios for backups, access control, individual media formats and retries deliberately
// use the hospital's optional-material policy. Default requirements are tested in policy.test.js.
const {types} = require('../../web/store');
module.exports = {allowAlbum:true, materials:Object.fromEntries(types.map(type=>[type,
  {image:'optional',video:'optional',summary:'optional',audio:true,text:true}]))};
