# fyrqo-tauri

Serves a [Fyrqo](https://www.fyrqo.com) app inside a Tauri 2 app, in-process and offline:

- `Handler`: answers the app's custom URI scheme (`fyrqo://localhost`) with the same stack as
  `fyrqo-server`: static files, pages, API routes, ISR. Responses are buffered (custom
  protocols don't stream), so streamed pages arrive whole. On Android a request that sends data
  answers 501: the WebView does not pass on its body.
  `Handler::load_in` gives it a folder for its databases, files and session key. Jobs and
  schedules run from the first request to `Handler::stop`, which ends with the app's `onStop`.
- `Bridge`: realtime channels over Tauri IPC (`fyrqo_open`, `fyrqo_send`, `fyrqo_close`).

It does not depend on `tauri`: `fyrqo tauri init` writes the glue into `src-tauri/src/lib.rs`
(see [Desktop & mobile apps](https://www.fyrqo.com/docs/apps)).
