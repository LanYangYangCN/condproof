// 演示：一条命令看完 condproof 能回答的问题。node examples/demo.mjs
//   1. 策略 sound：强验证器 + 强比较，并发写下守得住（audit sound）
//   2. RFC 默认 dial：Last-Modified 是弱验证器，同秒两次写共享日期 → lost-update 见证（CP110）
//   3. 签发弱 ETag 却用 If-Match 强比较：条件写恒 412（fail closed，CP102；证明仍 sound）
//   4. ifMatch 被声明为 ignore：带 If-Match 的写被直接执行（CP111 lost-update）
//   5. If-Range 的日期用 <= 比较：晚于 Last-Modified 仍回 206（CP141 divergence）
//   6. order 与 RFC 9110 §13.2.2 不一致：具体请求上判定分歧（CP130 divergence）
//   7. 某步标为 opaque：行为未声明，弃权不冒充 sound（CP150 unproven）
//   8. 单个请求：策略判定 vs RFC 参考判定（check-request：diverge / agree / unknown）
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  auditPolicy, checkRequest, renderAudit, renderCheckRequest, withExit,
} from '../src/index.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const FIX = (name) => JSON.parse(readFileSync(join(HERE, 'fixtures', name), 'utf8'));

const out = [];
const push = (text, code) => out.push(withExit(text, code));

const sound = auditPolicy(FIX('sound.json'));
push(renderAudit(sound), sound.exitCode);

const defaults = auditPolicy(FIX('defaults.json'));
push(renderAudit(defaults), defaults.exitCode);

const weakEtag = auditPolicy(FIX('weak-etag.json'));
push(renderAudit(weakEtag), weakEtag.exitCode);

const ifmatchIgnored = auditPolicy(FIX('ifmatch-ignored.json'));
push(renderAudit(ifmatchIgnored), ifmatchIgnored.exitCode);

const ifrangeLe = auditPolicy(FIX('ifrange-date-le.json'));
push(renderAudit(ifrangeLe), ifrangeLe.exitCode);

const orderSwapped = auditPolicy(FIX('order-swapped.json'));
push(renderAudit(orderSwapped), orderSwapped.exitCode);

const opaque = auditPolicy(FIX('opaque-step.json'));
push(renderAudit(opaque), opaque.exitCode);

const diverge = checkRequest(FIX('ifmatch-ignored.json'), FIX('request-put-stale-if-match.json'));
push(renderCheckRequest(diverge), diverge.exitCode);

const agree = checkRequest(FIX('sound.json'), FIX('request-put-stale-if-match.json'));
push(renderCheckRequest(agree), agree.exitCode);

const unknown = checkRequest(FIX('opaque-step.json'), FIX('request-get-if-none-match.json'));
push(renderCheckRequest(unknown), unknown.exitCode);

process.stdout.write(out.join('\n'));
process.exitCode = 0;
