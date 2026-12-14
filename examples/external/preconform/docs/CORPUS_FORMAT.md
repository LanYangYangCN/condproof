# Corpus format

Each file in `corpus/` is a JSON document with a `cases` array. The loader
requires a non-empty string `id` on every case and rejects duplicates within a
file. Nothing else in a file is interpreted by the runner; `description` and
`representation_reference` are documentation for readers.

## Common fields

| Field | Type | Meaning |
|---|---|---|
| `id` | string | Unique within the file; used in failure messages |
| `spec` | string | Section reference, e.g. `13.1.2` or `5.6.7` |
| `note` | string, optional | Why the case exists, or where implementations diverge |
| `permit` | array of objects, optional | Alternative acceptable expectations, same shape as `expect` |

A case passes when the observation matches `expect` or any entry in `permit`.
`permit` is used only where the specification grants a choice.

## `etag` cases

| Field | Type | Meaning |
|---|---|---|
| `value` | string | The `If-Match` / `If-None-Match` field value |
| `expect.kind` | `tag` \| `list` \| `star` \| `invalid` | What the value is |
| `expect.tag` | string | Present only for `kind: tag`; the rendered tag |
| `expect.tags` | array of strings | Present only for `kind: list`; rendered tags in order |

`kind: tag` means the value holds exactly one entity tag. `kind: list` is used
when the case is about list structure, including the empty list. `invalid` means
the value is not a field value the grammar accepts.

Rendered tags keep the `W/` prefix and the quotes, so `W/"v1"` and `"v1"` are
different strings and a case cannot pass by dropping weakness.

## `dates` cases

| Field | Type | Meaning |
|---|---|---|
| `value` | string | The HTTP-date to parse |
| `now` | string, optional | Reference instant for the rfc850 two-digit-year rule |
| `expect.valid` | boolean | Whether the value parses |
| `expect.instant` | string | Present only when valid; `YYYY-MM-DDTHH:MM:SSZ` |

`now` is required for any valid rfc850 case, because the two-digit year is
defined relative to the recipient's clock and a case must not change meaning
with the calendar. The corpus pins `Tue, 08 Dec 2026 00:00:00 GMT`.

## `preconditions` cases

| Field | Type | Meaning |
|---|---|---|
| `method` | string | Request method, upper case |
| `headers` | object | Conditional header fields present on the request |
| `representation` | object | The selected representation |
| `representation.exists` | boolean, default true | Whether a current representation exists |
| `representation.etag` | string or null | Current `ETag`, as sent |
| `representation.last_modified` | string or null | Current `Last-Modified`, as sent |
| `unconditional_status` | integer, default 200 | Status the request would get without conditional fields |
| `expect.outcome` | `perform` \| `not-modified` \| `precondition-failed` | The decision |
| `expect.status` | integer, optional | Status the decision implies |
| `ignored` | array of strings | Conditional fields the specification says must not be evaluated |

`ignored` is compared as a set and must be present on every case, even when
empty. It may only name the four conditional fields.

The runner also asserts that `not-modified` is `304` and `precondition-failed`
is `412`; a case that disagrees fails integrity tests rather than silently
redefining the vocabulary.

## `http` cases

| Field | Type | Meaning |
|---|---|---|
| `method` | string | Request method |
| `path` | string | Request target |
| `headers` | object, optional | Request header fields |
| `body` | string, optional | Request body, UTF-8 |
| `expect` | object | Expected exchange |
| `then` | object, optional | A second exchange that proves state |

`expect` and each `then.expect` may declare:

| Field | Type | Meaning |
|---|---|---|
| `status` | integer | Expected status code (required) |
| `headers_present` | array of strings | Headers that must be present, case-insensitive |
| `headers_absent` | array of strings | Headers that must be absent |
| `body` | string, optional | Exact expected body |
| `empty_body` | boolean, optional | The body must be zero bytes |

Every case starts from a reset fixture: `PUT /__reset` restores `/artifact.bin`
(body `0123456789abcdef`, `ETag "v1"`, `Last-Modified Wed, 21 Oct 2015
07:28:00 GMT`) and removes `/missing.bin`. The reset hook is a convention of
this repository; it is a `PUT` so a corpus file remains plain HTTP.

`then` exists because a status code cannot prove a write did not happen. The
cases where a precondition must block a `PUT` or `DELETE` all read the resource
back and assert its previous body.

## Adding a case

1. Quote the sentence of RFC 9110 that decides the case. If there is no such
   sentence, the case is an opinion and does not belong in the corpus.
2. Decide whether the rule is a requirement or an option. Requirements go in
   `expect`; options go in `permit`.
3. Give it an id that names what it tests, prefixed with the file it lives in.
4. Run `python -m preconform corpus` (or `check` for `http`).
5. If the reference implementation disagrees, decide which is wrong before
   changing either. A case exists to constrain the implementation, not to
   describe it. Both defects recorded in `RESULTS.md` were implementation bugs
   that a case caught.
