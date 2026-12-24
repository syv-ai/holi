export const closeToasts = (evaluate, text) =>
  evaluate(`(() => {
    const toasts = [...document.querySelectorAll('[data-sonner-toast]')].filter(e => e.innerText.includes(${JSON.stringify(text)}));
    for (const toast of toasts) toast.querySelector('[data-close-button]')?.click();
    return toasts.length === 0;
  })()`)
