/**
 * Puts each streamed region in place of its fallback (inlined once per streamed page). A region ends with
 * `<fyrqo-swap>`, not a script of its own, so the page's inline scripts are the same on every request and a
 * Content Security Policy can list their hashes. What the browser noted as sent for the elements around it (`$$html`, see
 * `dom/loader-router.ts`) has the region too then: with the fallback, the client router would take them for changed.
 */
export const SWAP_SCRIPT =
  '<script>customElements.get("fyrqo-swap")||customElements.define("fyrqo-swap",class extends HTMLElement{connectedCallback(){const t=this.previousElementSibling;if(t?.dataset.fq){const f=document.getElementById("fq"+t.dataset.fq);for(let e=f;e=e?.parentElement;)e.$$html&&=e.$$html.replace(f.outerHTML,()=>t.innerHTML);f?.replaceWith(t.content);t.remove()}this.remove()}})</script>'
