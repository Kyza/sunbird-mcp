# No file uploads; the session call body is JSON or text

`phoenix.fetch` and `phoenix.discord.*` take a `body` of `string | object` (`crates/runtime/phoenix.d.ts`, `js/http.rs`), which Sunbird serialises as JSON — there is no binary or multipart path. Sending an attachment would mean the bridge holding a Discord token of its own, which is the thing this design exists to avoid. Reading attachments (their URLs) works, so the Tools return them; uploads are out of scope until Sunbird grows a binary body.
