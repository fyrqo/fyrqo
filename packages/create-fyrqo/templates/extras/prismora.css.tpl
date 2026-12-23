@layer base;
@import "@prismora/elements/css/theme.css";

@layer base {
  :root {
    background: var(--pm-color-bg-canvas);
    color: var(--pm-color-fg);
    font-family: var(--pm-font-sans, system-ui, sans-serif);
  }

  button {
    background: var(--pm-color-accent-solid);
    color: var(--pm-color-accent-on-solid);
    border: 1px solid transparent;
    border-radius: var(--pm-radius-md);
  }
}
