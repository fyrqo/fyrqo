/**
 * The page's stylesheet: Fyrqo's own, with no UI dependency. Colors are `light-dark()` pairs over Prismora's tokens
 * (`--pm-*`), so a Prismora stylesheet (`api.docs.theme.stylesheet`) restyles it; `theme.accent` and `theme.css`
 * change the rest. The color scheme follows the system, and the toggle pins one through `<meta name="color-scheme">`.
 */

const TOKENS = `:root{color-scheme:light dark;
--fq-accent:var(--pm-accent-9,light-dark(oklch(55% 0.19 45),oklch(74% 0.16 55)));
--fq-on-accent:var(--pm-accent-contrast,light-dark(#fff,oklch(18% 0.02 50)));
--fq-bg:var(--pm-neutral-1,light-dark(oklch(99.2% 0.003 70),oklch(16.5% 0.01 260)));
--fq-panel:var(--pm-neutral-2,light-dark(oklch(97.4% 0.005 70),oklch(19.5% 0.012 260)));
--fq-raised:var(--pm-neutral-3,light-dark(oklch(95% 0.006 70),oklch(23% 0.014 260)));
--fq-line:var(--pm-neutral-6,light-dark(oklch(89% 0.008 70),oklch(31% 0.014 260)));
--fq-text:var(--pm-neutral-12,light-dark(oklch(22% 0.012 260),oklch(94% 0.006 260)));
--fq-muted:var(--pm-neutral-11,light-dark(oklch(46% 0.012 260),oklch(75% 0.01 260)));
--fq-font:var(--pm-font-body,ui-sans-serif,system-ui,sans-serif);
--fq-mono:var(--pm-font-mono,ui-monospace,SFMono-Regular,Menlo,Consolas,monospace);
--fq-radius:var(--pm-radius-3,.6rem);
--fq-blue:light-dark(oklch(47% 0.15 255),oklch(78% 0.11 250));
--fq-green:light-dark(oklch(46% 0.13 150),oklch(79% 0.14 150));
--fq-amber:light-dark(oklch(50% 0.12 70),oklch(82% 0.13 80));
--fq-red:light-dark(oklch(50% 0.18 25),oklch(76% 0.13 25));
--fq-violet:light-dark(oklch(48% 0.17 300),oklch(78% 0.12 300));
--fq-gray:light-dark(oklch(48% 0.01 260),oklch(76% 0.01 260))}
:root:has(>head>meta[name=color-scheme][content=dark]){color-scheme:dark}
:root:has(>head>meta[name=color-scheme][content=light]){color-scheme:light}`

const BASE = `*{box-sizing:border-box}
html{scroll-padding-top:4.5rem;accent-color:var(--fq-accent)}
body{margin:0;background:var(--fq-bg);color:var(--fq-text);font:15px/1.6 var(--fq-font);-webkit-text-size-adjust:100%}
a{color:var(--fq-accent);text-underline-offset:.15em}
code,pre,kbd,textarea{font-family:var(--fq-mono);font-size:.875em}
:focus-visible{outline:2px solid var(--fq-accent);outline-offset:2px;border-radius:.25rem}
[hidden]{display:none!important}
.fq-sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
.fq-skip{position:absolute;left:1rem;top:-4rem;z-index:20;background:var(--fq-panel);padding:.5rem 1rem;border-radius:var(--fq-radius)}.fq-skip:focus{top:1rem}
pre{background:var(--fq-panel);border:1px solid var(--fq-line);border-radius:var(--fq-radius);padding:.8rem 1rem;overflow:auto;margin:.5rem 0;line-height:1.5}
details>summary{cursor:pointer}
h1,h2,h3,h4,h5,h6{line-height:1.25;text-wrap:balance}`

const LAYOUT = `.fq-top{position:sticky;top:0;z-index:10;display:flex;flex-wrap:wrap;align-items:center;gap:.5rem 1rem;padding:.6rem clamp(1rem,3vw,2rem);background:color-mix(in oklab,var(--fq-bg) 88%,transparent);backdrop-filter:blur(10px);border-bottom:1px solid var(--fq-line)}
.fq-brand{display:flex;align-items:center;gap:.5rem;font-weight:700;color:inherit;text-decoration:none;margin-right:auto}.fq-brand img{height:1.6rem}
.fq-tools{display:flex;flex-wrap:wrap;align-items:center;gap:.5rem}
.fq-field{display:flex;align-items:center;gap:.4rem;font-size:.85rem;color:var(--fq-muted)}
select,input,textarea{font:inherit;color:inherit;background:var(--fq-bg);border:1px solid var(--fq-line);border-radius:.45rem;padding:.4rem .55rem;min-width:0}
textarea{width:100%;resize:vertical}
.fq-btn,.fq-btn2{font:inherit;font-size:.88rem;font-weight:600;border-radius:.45rem;padding:.42rem .85rem;cursor:pointer;border:1px solid var(--fq-line);background:var(--fq-panel);color:inherit}
.fq-btn{background:var(--fq-accent);color:var(--fq-on-accent);border-color:transparent}
.fq-to-light{display:none}
:root:has(>head>meta[name=color-scheme][content=dark]) .fq-to-light{display:inline}
:root:has(>head>meta[name=color-scheme][content=dark]) .fq-to-dark{display:none}
@media (prefers-color-scheme:dark){:root:has(>head>meta[name=color-scheme][content="light dark"]) .fq-to-light{display:inline}:root:has(>head>meta[name=color-scheme][content="light dark"]) .fq-to-dark{display:none}}
.fq-svc{position:relative}.fq-svc>summary{list-style:none;padding:.35rem .7rem;border:1px solid var(--fq-line);border-radius:.45rem;font-weight:600}.fq-svc>summary::after{content:" ▾"}
.fq-svc nav{position:absolute;z-index:11;top:calc(100% + .3rem);left:0;min-width:14rem;background:var(--fq-panel);border:1px solid var(--fq-line);border-radius:var(--fq-radius);padding:.3rem;box-shadow:0 8px 30px oklch(0% 0 0/.18)}
.fq-svc ul{list-style:none;margin:0;padding:0}.fq-svc a{display:block;padding:.35rem .6rem;border-radius:.35rem;color:inherit;text-decoration:none}.fq-svc a:hover,.fq-svc a[aria-current]{background:var(--fq-raised)}
.fq{display:grid;grid-template-columns:minmax(0,17.5rem) minmax(0,1fr)}
.fq-side{position:sticky;top:3.4rem;align-self:start;height:calc(100dvh - 3.4rem);overflow:auto;padding:1rem;border-right:1px solid var(--fq-line);background:var(--fq-panel);scrollbar-width:thin}
.fq-menu>summary{display:none}
.fq-search{position:relative}.fq-search input{width:100%;padding-right:2rem}.fq-search kbd{position:absolute;right:.5rem;top:50%;translate:0 -50%;font-size:.75rem;color:var(--fq-muted);border:1px solid var(--fq-line);border-radius:.3rem;padding:0 .3rem}
.fq-status{border:0;margin:.8rem 0 0;padding:0;display:flex;flex-wrap:wrap;gap:.3rem}.fq-status legend{font-size:.72rem;text-transform:uppercase;letter-spacing:.06em;color:var(--fq-muted);margin-bottom:.3rem}
.fq-chip{display:inline-flex;align-items:center;gap:.3rem;font-size:.8rem;padding:.15rem .5rem;border:1px solid var(--fq-line);border-radius:99px;cursor:pointer;background:var(--fq-bg)}.fq-chip:has(:checked){border-color:var(--fq-accent)}
.fq-nav{margin-top:.8rem;font-size:.875rem}.fq-nav ul{list-style:none;margin:0;padding:0}.fq-nav ul ul{padding-left:.6rem;border-left:1px solid var(--fq-line);margin-left:.4rem}
.fq-nav summary{font-weight:650;padding:.3rem .2rem;border-radius:.35rem}.fq-nav summary:hover{background:var(--fq-raised)}
.fq-nav a{display:flex;align-items:center;gap:.45rem;padding:.22rem .4rem;border-radius:.35rem;color:inherit;text-decoration:none}.fq-nav a:hover{background:var(--fq-raised)}
.fq-nav .fq-m{font-size:.6rem;min-width:2.9rem;text-align:center}.fq-l{flex:1;overflow-wrap:anywhere}
main{min-width:0;padding:1.5rem clamp(1rem,4vw,3rem) 4rem}
.fq-intro{padding-bottom:1.5rem;border-bottom:1px solid var(--fq-line)}.fq-intro>*{max-width:52rem}.fq-intro h1{font-size:clamp(1.7rem,3vw,2.3rem);margin:.4rem 0}
.fq-meta,.fq-note,.fq-desc,.fq-rules,.fq-lead{color:var(--fq-muted)}.fq-meta{margin:0;font-size:.9rem}.fq-note{font-size:.85rem}.fq-lead{font-size:1.02rem}
.fq-sub{font-size:1rem;margin:1.4rem 0 .4rem}.fq-servers{margin:0;padding-left:1.2rem}
@media (max-width:60rem){.fq{grid-template-columns:minmax(0,1fr)}.fq-side{position:static;height:auto;border-right:0;border-bottom:1px solid var(--fq-line)}.fq-menu>summary{display:list-item;font-weight:650}.fq-brand{min-width:0;flex:1}.fq-brand span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}#fq-theme{order:1}.fq-svc{order:2}.fq-tools{order:3;flex-basis:100%}#fq-theme .fq-tl{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}}`

const PARTS = `.fq-group{margin-top:2.5rem}.fq-group .fq-group{margin-top:1.5rem}
.fq-group-h,.fq-part>h2{display:flex;flex-wrap:wrap;align-items:center;gap:.5rem}
.fq-perma{opacity:0;text-decoration:none;color:var(--fq-muted);font-weight:400;margin-left:.25rem}
:is(h1,h2,h3,h4,h5,h6):hover>.fq-perma,.fq-perma:focus-visible{opacity:1}
.fq-op{display:grid;grid-template-columns:minmax(0,1fr);gap:0 2.5rem;padding:1.8rem 0;border-top:1px solid var(--fq-line);scroll-margin-top:4rem}
@media (min-width:90rem){.fq-op{grid-template-columns:minmax(0,1fr) minmax(0,1fr)}.fq-op-code{position:sticky;top:4.5rem;align-self:start;max-height:calc(100dvh - 5.5rem);overflow:auto}}
.fq-op-h{display:flex;flex-wrap:wrap;align-items:center;gap:.5rem;font-size:1.1rem;margin:0 0 .5rem}
.fq-path{font-size:1rem;overflow-wrap:anywhere}
.fq-m{display:inline-block;font:700 .7rem/1 var(--fq-mono);letter-spacing:.03em;padding:.32rem .45rem;border-radius:.35rem;color:#fff;background:oklch(45% 0.02 260)}
.fq-m-get{background:oklch(47% 0.15 255)}.fq-m-post{background:oklch(46% 0.13 150)}.fq-m-put,.fq-m-patch{background:oklch(48% 0.12 70)}.fq-m-delete{background:oklch(50% 0.18 25)}.fq-m-query{background:oklch(48% 0.17 300)}
.fq-sum{font-weight:600;margin:.2rem 0}
.fq-badge{display:inline-block;font:600 .72rem/1.5 var(--fq-font);padding:0 .5rem;border-radius:99px;color:var(--c,var(--fq-gray));background:color-mix(in oklab,var(--c,var(--fq-gray)) 14%,transparent);border:1px solid color-mix(in oklab,var(--c,var(--fq-gray)) 35%,transparent);vertical-align:middle}
.fq-s-beta{--c:var(--fq-blue)}.fq-s-experimental{--c:var(--fq-violet)}.fq-s-deprecated{--c:var(--fq-amber)}.fq-s-retired{--c:var(--fq-red)}.fq-s-live{--c:var(--fq-green)}
.fq-break{--c:var(--fq-red)}.fq-ok{--c:var(--fq-green)}
.fq-dot{display:inline-block;width:.55rem;height:.55rem;border-radius:50%;background:var(--c,var(--fq-gray));flex:none}
.fq-banner{margin:.7rem 0;padding:.65rem .9rem;border-radius:var(--fq-radius);border:1px solid color-mix(in oklab,var(--c,var(--fq-blue)) 40%,transparent);border-left-width:4px;background:color-mix(in oklab,var(--c,var(--fq-blue)) 9%,transparent);font-size:.9rem}
.fq-banner.fq-past{--c:var(--fq-red)}
.fq-op-deprecated .fq-path,.fq-op-retired .fq-path{text-decoration:line-through;text-decoration-thickness:1px}
.fq-facts{display:grid;gap:.25rem;margin:.8rem 0;font-size:.9rem}.fq-facts div{display:grid;grid-template-columns:7.5rem minmax(0,1fr);gap:.5rem}.fq-facts dt{color:var(--fq-muted)}.fq-facts dd{margin:0;overflow-wrap:anywhere}.fq-facts dd code{display:inline-block;max-width:100%}
.fq-label{font-size:.78rem;text-transform:uppercase;letter-spacing:.06em;color:var(--fq-muted);margin:1.4rem 0 .4rem}.fq-label small{text-transform:none;letter-spacing:0}
.fq-params{list-style:none;margin:0;padding:0;border-top:1px solid var(--fq-line)}.fq-params>li{padding:.55rem 0;border-bottom:1px solid var(--fq-line)}.fq-params p{margin:.2rem 0 0}
.fq-name{font-weight:650;color:var(--fq-text)}.fq-in{font-size:.75rem;color:var(--fq-muted)}.fq-type{color:var(--fq-muted);font-family:var(--fq-mono);font-size:.82rem}.fq-req{color:var(--fq-red);font-size:.75rem;font-weight:600}.fq-rules{font-size:.8rem}
.fq-tree{list-style:none;margin:.3rem 0;padding-left:.9rem;border-left:1px solid var(--fq-line)}.fq-tree li{margin:.3rem 0}.fq-tree p{margin:.1rem 0}
.fq-of{font-size:.8rem;color:var(--fq-muted);margin:.5rem 0 .2rem}.fq-variants{margin:.2rem 0;padding-left:1.2rem}
.fq-res{border:1px solid var(--fq-line);border-radius:var(--fq-radius);margin:.4rem 0;padding:.45rem .75rem}.fq-res>summary{font-size:.9rem}
.fq-code{font-family:var(--fq-mono);font-weight:700}.fq-c1,.fq-c3{color:var(--fq-blue)}.fq-c2{color:var(--fq-green)}.fq-c4{color:var(--fq-amber)}.fq-c5{color:var(--fq-red)}
.fq-ex>summary{font-size:.85rem;color:var(--fq-muted)}
.fq-samples{margin-bottom:1rem}.fq-samples>details>summary{font-size:.85rem;font-weight:600;padding:.35rem .7rem;color:var(--fq-muted)}.fq-samples>details[open]>summary{color:var(--fq-text)}
@supports selector(::details-content){.fq-samples{display:grid;grid-template-columns:auto auto auto 1fr;align-items:end;border-bottom:1px solid var(--fq-line)}.fq-samples>details{display:contents}.fq-samples>details>summary{grid-row:1;list-style:none;border-bottom:2px solid transparent}.fq-samples>details[open]>summary{border-bottom-color:var(--fq-accent)}.fq-samples>details::details-content{grid-row:2;grid-column:1/-1}}
.fq-snip{display:grid;grid-template-columns:minmax(0,1fr) auto;background:var(--fq-panel);border:1px solid var(--fq-line);border-radius:var(--fq-radius);margin:.5rem 0}.fq-snip pre{grid-area:1/1;margin:0;border:0;background:none}.fq-copy{grid-area:1/2;align-self:start;margin:.4rem .4rem 0 0;font:600 .72rem var(--fq-font);padding:.2rem .5rem;border-radius:.35rem;border:1px solid var(--fq-line);background:var(--fq-bg);color:var(--fq-muted);cursor:pointer}
.fq-try{border:1px solid var(--fq-line);border-radius:var(--fq-radius);background:var(--fq-panel);padding:.5rem .9rem}.fq-try>summary{font-weight:700;color:var(--fq-accent)}
.fq-tryf{display:grid;gap:.75rem;margin:.75rem 0 .3rem}.fq-tryf label,.fq-authf label{display:grid;gap:.2rem;font-size:.85rem}.fq-tryf small,.fq-authf small{color:var(--fq-muted);font-weight:400}
.fq-grid{display:grid;gap:.6rem;grid-template-columns:repeat(auto-fill,minmax(11rem,1fr))}.fq-fields{padding:.6rem;border:1px dashed var(--fq-line);border-radius:var(--fq-radius)}
.fq-actions{display:flex;flex-wrap:wrap;align-items:center;gap:.6rem}
.fq-out:empty{display:none}.fq-out{border-top:1px solid var(--fq-line);padding-top:.5rem}.fq-st{margin:.2rem 0}.fq-err{color:var(--fq-red)}
dialog{border:1px solid var(--fq-line);border-radius:calc(var(--fq-radius) * 1.5);background:var(--fq-bg);color:inherit;width:min(30rem,calc(100vw - 2rem));padding:1.25rem}dialog::backdrop{background:oklch(0% 0 0/.45)}
.fq-authf{display:grid;gap:.8rem}.fq-authf h2{margin:0;font-size:1.2rem}.fq-authf fieldset{border:1px solid var(--fq-line);border-radius:var(--fq-radius);display:grid;gap:.5rem}
.fq-part{margin-top:3rem}.fq-schema{padding:1.2rem 0;border-top:1px solid var(--fq-line);scroll-margin-top:4rem}.fq-schema h3{display:flex;flex-wrap:wrap;gap:.5rem;align-items:center;margin:0 0 .4rem}
.fq-changes{list-style:none;padding:0}.fq-changes li{padding:.3rem 0;border-bottom:1px solid var(--fq-line);overflow-wrap:anywhere}
@media (forced-colors:active){.fq-m,.fq-badge,.fq-dot,.fq-banner{border:1px solid CanvasText;forced-color-adjust:auto}}
@media print{.fq-top,.fq-side,.fq-try,.fq-copy{display:none}.fq{display:block}}`

/** The stylesheet, with the theme's accent and CSS after it. */
export function stylesheet(theme: {
  accent?: string | undefined
  css?: string | undefined
}): string {
  const accent = theme.accent ? `:root{--fq-accent:${theme.accent}}` : ''
  return `${TOKENS}\n${BASE}\n${LAYOUT}\n${PARTS}${accent}${theme.css ?? ''}`
}
