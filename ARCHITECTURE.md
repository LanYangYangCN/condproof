# condproof 架构

## 一句话

`condproof` 不替你实现 HTTP 服务器、不代理真实请求、不改策略文件。它只回答一个问题：
**这份被声明的条件请求前置条件处理策略（RFC 9110 §13），在并发写下是否守得住 lost update，求值是否与 RFC 参考一致？**
如果守不住，给出一个可复现的见证请求。

## 判什么 / 不判什么

- **判**：给定一份策略 `condproof.policy.v1`（一组 dial：签发什么验证器、五步怎么求值、按什么顺序、哪些方法豁免、非 2xx 怎么处理），
  输出三值结论之一（`sound` / `flawed` / `unproven`）；给出结构证明义务、发现列表与具体见证
  （`lost-update` / `divergence` / `unusable`）；支持对单个请求做「策略会怎么判、与 RFC 参考是否一致」的对照（`check-request`）。
- **不判**：不检查服务器其它行为（缓存头、内容协商、认证）、不判断验证器「够不够随机」、不验证真实网络时序；
  不声称见证搜索覆盖全部输入（见证搜索是有限探针集合，`sound` 由结构证明与交叉核对负责）；
  不把「策略没有声明」的步骤猜成标准行为 —— 未声明即 `opaque` → `unproven` 弃权。

## 策略 dial（`src/policy.mjs`）

策略就是审计对象。缺省值即 RFC 9110 的标准语义；每一个非标准取值都是一条「被声明的偏离」：

| 字段 | 取值 | 缺省 | 含义 |
|---|---|---|---|
| `schema` | `condproof.policy.v1` | 必填 | 版本标识；不匹配 → `PolicyError`（退出 2） |
| `validators.etag` | `strong` / `weak` / `none` | `strong` | 资源签发什么 ETag；`weak` 过不了 If-Match 强比较（CP102） |
| `validators.lastModified` | `strong` / `weak` / `none` | `weak` | Last-Modified 是强验证器还是 1 秒粒度的弱验证器（CP110 / CP143） |
| `ifMatch` | `strong` / `weak` / `ignore` / `opaque` | `strong` | If-Match 的比较强度或是否被忽略 |
| `ifUnmodifiedSince` | `standard` / `always` / `ignore` / `opaque` | `standard` | 有 If-Match 时是否仍求值（RFC 要求忽略） |
| `ifNoneMatch` | `weak` / `strong` / `ignore` / `opaque` | `weak` | If-None-Match 的比较强度或是否被忽略 |
| `ifNoneMatchStar` | `exists` / `always-true` / `always-false` | `exists` | `*` 的语义：存在时为假 / 恒真 / 恒假 |
| `ifModifiedSince` | `standard` / `always` / `ignore` / `opaque` | `standard` | 方法与非 If-None-Match 门槛是否生效 |
| `ifRange` | `standard` / `weak-etag` / `date-le` / `date-exact` / `ignore` / `opaque` | `standard` | If-Range 的标签比较与日期比较（精确相等 vs `<=`） |
| `order` | 五步的一个排列 | RFC 顺序 | 步骤求值顺序 |
| `non2xx` | `ignore-preconditions` / `evaluate-first` | `ignore-preconditions` | 无条件响应非 2xx 时是否仍求值前置条件（CP131） |
| `ignoreMethods` | 方法名数组 | `CONNECT, OPTIONS, TRACE` | 哪些方法完全跳过前置条件；写入 `PUT/PATCH/DELETE/POST` → CP115 |

未知字段、非法枚举、`order` 不是五步排列、重复方法名一律 `PolicyError`，不静默回落缺省值。

## 两条独立证据 + 交叉核对

| 路径 | 怎么做 | 用途 |
|---|---|---|
| `provePolicy`（结构证明，`src/proof.mjs`） | **不生成任何请求、不 import 求值器与见证搜索**，只从 dial 推导每条「更新守卫」义务（G-IF-MATCH / G-IUS / G-INM-STAR / G-INM-TAG / G-METHODS / G-SOME-GUARD + OPAQUE-*）是否必然挡住陈旧写 | 给出 sound 的依据；只关于 lost-update 守卫 |
| `collectWitnesses`（见证搜索，`src/witness.mjs`） | 构造具体请求（固定时间戳 T0/T1），**同时**问策略求值器与 RFC 参考求值器；只有策略真的放行（lost-update）、真的分歧（divergence）或守卫真的不可用（unusable）才出见证 | 找到就给出可复现的请求；找不到不代表 sound |
| `crossCheck`（`src/audit.mjs`） | 两层证据必须同向，否则发 `CP151`（`unproven`）弃权 | 防止「证明说 sound 却有丢失更新见证」这类自相矛盾 |

`crossCheck` 的三条判据（`GUARD_CODES = CP101, CP110–CP115, CP121, CP122`）：

- 证明说 `sound`，见证搜索却找到了 `lost-update` 见证 → `CP151 proof:witness-mismatch`；
- 证明说 `unsound`，见证搜索却没有构造出守卫缺陷见证 → `CP151 proof:missing-witness`；
- 证明说 `unproven`，却没有任何 `CP150` / `CP151` 说明原因 → `CP151 proof:no-reason`。

**口径说明**：`proof.status` 只关于「更新守卫（lost-update）」。与 RFC 参考的分歧见证（`divergence`）
可以出现在 `proof = sound` 的策略里 —— 那是求值缺陷（例如 CP130 顺序偏离、CP141 If-Range 日期用 `<=`），
不是两层证据矛盾，所以不触发 `CP151`。`CP102`（弱 ETag 让 If-Match 恒 412）是 fail-closed 的「不可用」，
不算守卫缺陷见证。`CP151` 的 `witness.kind` 是 `proof-contradiction`（带 `source: 'proof:…'`），
不计入 `counts.witnesses`（后者只数 `lost-update` / `divergence` / `unusable` 三种具体见证）。

**一个必须说清的事实**：CP101（无验证器）与 CP110（Last-Modified 弱验证器同秒写）的 lost-update 见证里，
**RFC 参考求值器同样执行**（策略 204 / 参考 204）—— 缺陷在验证器强度而不在求值，RFC 允许服务器签发弱验证器，
代价是同一秒内的条件写挡不住。其余守卫缺陷见证里参考求值器回 412，是策略单方面放行。

`proof.mjs` 只依赖 `policy`，**不 import `evaluate` / `reference` / `witness`**；这条边界由分层表断言。

## 依赖分层（`scripts/check-rules-sync.mjs` 解析此表并逐条断言 import 方向）

| 层 | 模块 | 允许 import |
|---|---|---|
| L0 | errors, etag, httpdate, rules, verdict, version | （无内部依赖） |
| L1 | policy, reference | L0 |
| L2 | evaluate, proof | L0–L1 |
| L3 | witness | L0–L2 |
| L4 | audit | L0–L3 |
| L5 | report | L0–L4 |
| L6 | cli | L0–L5 |
| L7 | index | L0–L6 |

规则：**import / re-export 只能向下**（层号严格更小）。新增模块必须同时补这张表，
否则 `npm run sync` 直接红。表里的模块在 `src/` 下不存在也会红（表不能比代码旧）。
`reference.mjs` 在 L1 而不是 L0：它解析 ETag 与 HTTP-date，依赖 `etag` / `httpdate`。

## 数据流

```
policy.json
   │
   ├─ validatePolicy ──► 结构不合法 ──► PolicyError（CLI 退出 2）
   │
   ├─ provePolicy(policy)        ──► { status, obligations[] }        （不生成请求）
   ├─ collectWitnesses(policy)   ──► 具体请求的见证（lost-update / divergence / unusable）
   │      └─ 每个探针同时调 evaluatePolicy（按 dial 走）与 evaluateReference（按 RFC 走）
   │
   ├─ opaqueSteps(policy)        ──► 每个 opaque 步骤一条 CP150
   ├─ crossCheck(proof, merged)  ──► 两层证据矛盾 / 没给理由 ──► CP151
   ├─ sortFindings（规则表顺序 → witness.kind|step/source → message）
   ▼
 verdictFromFindings：flawed（critical/error/warning）> unproven（unproven）> sound
```

`check-request` 走另一条路径：同一请求分别交给 `evaluatePolicy`（策略 dial）与 `evaluateReference`（RFC 六步），
结果相同 → `agree`（0）；不同 → `diverge`（1）并归因到对应规则码；走到 opaque 步骤 → `unknown`（3）。

## 三值结论 ↔ 退出码

| 结论 | 含义 | 退出码 |
|---|---|---|
| `sound` | 没有任何缺陷见证（lost-update / divergence / unusable），证明义务闭环，两层证据同向 | 0 |
| `flawed` | 至少存在一条可复现的缺陷见证（丢失更新、守卫不可用、与 RFC 参考分歧） | 1 |
| `unproven` | 策略声明了模型外（opaque）行为，或两层证据矛盾 —— 弃权，不冒充 sound | 3 |

`check-request` 的退出码：0 `agree` / 1 `diverge` / 3 `unknown`。用法错误 / 策略或请求不合法退出 2。

严重度到结论的映射：`critical / error / warning` → `flawed`；`unproven` → `unproven`。

## 25 条规则 / 6 层

| 层 | 规则码 | 严重度 | 标题 | 说明 |
|---|---|---|---|---|
| validator | CP101 | critical | validator-none | 既不签发 ETag 也不签发 Last-Modified：客户端构造不出条件写，只能无条件覆盖 |
| validator | CP102 | warning | weak-etag-if-match-unusable | 签发的弱 ETag 过不了 If-Match 强比较：If-Match 条件写恒 412（fail closed，不可用） |
| guard | CP110 | critical | lost-update-if-unmodified-since | Last-Modified 是弱验证器：同一秒内两次写共享日期，If-Unmodified-Since 放行第二次写 |
| guard | CP111 | critical | lost-update-if-match-ignored | ifMatch 声明为 ignore：带 If-Match 的写被直接执行（RFC 要求不匹配时 412） |
| guard | CP112 | critical | lost-update-if-none-match-ignored | ifNoneMatch 声明为 ignore：If-None-Match: * 的并发创建被直接执行 |
| guard | CP113 | critical | lost-update-if-none-match-star | If-None-Match: * 被当成永不匹配（always-true）：已存在资源上的条件创建被执行 |
| guard | CP114 | critical | lost-update-if-unmodified-ignored | ifUnmodifiedSince 声明为 ignore：带过期日期的 If-Unmodified-Since 写被执行 |
| guard | CP115 | critical | lost-update-method-ignored | 状态变更方法被列进 ignoreMethods：该方法上的前置条件全部不求值 |
| compare | CP116 | error | if-none-match-ignored | ifNoneMatch 声明为 ignore：带 If-None-Match 的 GET 未被判 304 |
| compare | CP120 | error | if-match-weak-compare | If-Match 用弱比较：If-Match: W/"v1" 对当前 "v1" 被放行（RFC 要求强比较 → 412） |
| compare | CP121 | critical | lost-update-if-match-weak-compare | 弱 ETag + If-Match 弱比较：语义等价的并发修改保持同一 opaque-tag，条件写被放行 |
| compare | CP122 | critical | if-none-match-strong-compare | If-None-Match 用强比较：请求里的弱标签对当前标签不匹配，条件写被执行（RFC 要求弱比较 → 412） |
| compare | CP123 | error | if-none-match-star-always-false | If-None-Match: * 恒匹配（always-false）：对不存在资源的条件创建被判 412（RFC 201） |
| order | CP130 | error | order-deviation | order 与 RFC 9110 §13.2.2 的步骤顺序不一致：具体请求上策略与参考判定分歧 |
| order | CP131 | error | non2xx-evaluated-first | non2xx 声明为 evaluate-first：本应 404 的请求被前置条件改判 412（RFC §13.2.1 必须忽略） |
| order | CP132 | error | method-not-ignored | ignoreMethods 漏掉 CONNECT / OPTIONS / TRACE 之一：该方法的请求被前置条件改判 |
| order | CP133 | error | if-modified-since-always | ifModifiedSince 声明为 always：有 If-None-Match 时仍求值 If-Modified-Since（RFC 必须忽略） |
| order | CP134 | error | if-unmodified-since-always | ifUnmodifiedSince 声明为 always：有 If-Match 时仍求值 If-Unmodified-Since（RFC 必须忽略） |
| order | CP135 | error | if-modified-since-ignored | ifModifiedSince 声明为 ignore：带 If-Modified-Since 的 GET 未被判 304 |
| range | CP140 | error | if-range-weak-etag | If-Range 用弱比较：If-Range: W/"v1" 对当前标签应用 Range 回 206（RFC 强比较 → 忽略 Range 回 200） |
| range | CP141 | error | if-range-date-le | If-Range 的日期用 <= 比较而非精确相等：日期晚于 Last-Modified 仍应用 Range 回 206（RFC → 200） |
| range | CP142 | error | if-range-ignored | If-Range 声明为 ignore：Range 无条件应用，陈旧的 If-Range 仍回 206（RFC → 200） |
| range | CP143 | error | if-range-date-not-strong | ifRange 为 date-exact 但 Last-Modified 是弱验证器：If-Range 日期被当成强验证器，回 206（RFC → 200） |
| meta | CP150 | unproven | unmodeled-behavior | 策略把某步标为 opaque：该步求值行为未声明，无法判定（弃权） |
| meta | CP151 | unproven | proof-witness-contradiction | 结构证明与见证搜索互相矛盾，或未决义务没有说明原因 |

每条规则在 `src/` 里都有发射点，`npm run sync` 逐条核对（25 条 / 6 层 / 4 种严重度：critical 9 · error 13 · warning 1 · unproven 2）。
`witness: 'fixture'` 的 24 条必须被夹具矩阵真实触发；`CP151` 是防御性分支，只在注入证明或变异测试里触发。

## 屏幕渲染的三条纪律（`src/report.mjs`）

1. **机器可读的字符串不能原样印到屏幕上**：策略名、请求头值里可能有控制字符，屏幕上一律走 `show()` / `screenText()`。
2. **退出码行由 CLI 层 `withExit()` 统一追加到最后一行**：渲染函数只把「结论 …」写在倒数第二行，
   报告体无论多长、分几段，最后一行永远是 `退出码 N`，且与真实 `process.exitCode` 同源。
3. **`--json` 输出不追加退出码文本行**：退出码在 JSON 的 `exitCode` 字段里，同时带 `version`。

## 归因的边界

- **`sound` 只对这份策略成立**：策略 dial 的语义就是 `src/evaluate.mjs` 实现的那一组；真实服务器若在策略之外还有别的行为，结论不适用。
- **见证搜索是有限的**：探针是固定时间戳下的确定性构造；「没找到见证」不构成 sound，sound 只来自结构证明与两层同向。
- **RFC 参考求值器是 `reference.mjs` 的六步实现**，其外部正确性由 `npm run crosscheck` 对 `preconform` 语料（50 + 21 + 21 条，MIT，见
  `examples/external/preconform/`）逐条对账、以及 `scripts/crosscheck.mjs` 里的独立重实现负责 —— 不靠自证。
- **CP110 / CP101 的「参考也执行」是 RFC 的真实边界**：弱验证器 / 无验证器时，服务器合规地执行了写，却仍然丢了更新；
  这正是本工具要指出的「合规但不安全」。
- **`CP151` 是自检不是证明**：两层证据共享 `policy.mjs` 的 dial 归一与 `verdict.mjs` 的结论合成；
  它们各自的正确性由单元测试、外部语料对账与独立重实现负责。
- **外部语料出处**：`examples/external/preconform/` 来自 `Wsh7Ash/preconform`（MIT，Copyright (c) 2026 Wsh7Ash），
  仅作参考求值器的对账基准；本工具不复制其实现，也不声称与其功能等同。
