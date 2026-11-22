'use strict';
const {join}=require('node:path');
function suite(root,rules){const map=require(join(root,'engine/maps.json'));const core=require(join(root,'engine/core',(rules==='supply'?'supply':'standard')+'.cjs'));return {core,map,rules,maxTurns:1800,matchMs:60000,turnMs:2000};}
module.exports={suite};

