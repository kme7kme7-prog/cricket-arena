import {createLocalAdapter} from './match-runner.js';
import {checkBotSource} from '../sandbox/sandbox-check.js';

// 作者评测检查原始返回值；比赛本身仍保留规范化非法动作的兼容行为。
export function createStrictLocalAdapter(source) {
  const checked=checkBotSource(source);
  if(!checked.ok)throw Object.assign(new Error(checked.error),{code:'error'});
  return createLocalAdapter(source+`
;(()=>{
 const participant=decide;
 decide=function(state){
  const value=participant(state);
  if(!value||typeof value!=='object'||Array.isArray(value)||typeof value.then==='function'
   ||!['up','right','down','left','stay'].includes(value.move)||typeof value.fire!=='boolean'
   ||(value.intent!==undefined&&!['advance','flank','hold','pursue','retreat','resupply','defend','siege'].includes(value.intent)))
   throw new Error('原始动作违反参赛合同：必须返回合法 move、布尔 fire 和可选 intent');
  return value;
 };
})();`);
}
