export function moveTabFocus(event: React.KeyboardEvent<HTMLButtonElement>, index: number) {
  const tabs = event.currentTarget.parentElement!.children;
  let next: number;
  switch (event.key) {
    case "ArrowLeft": next = (index + tabs.length - 1) % tabs.length; break;
    case "ArrowRight": next = (index + 1) % tabs.length; break;
    case "Home": next = 0; break;
    case "End": next = tabs.length - 1; break;
    default: return;
  }
  event.preventDefault();
  const tab = tabs[next] as HTMLElement;
  tab.focus();
  tab.scrollIntoView?.({ inline: "nearest", block: "nearest" });
}
