/** What has been entered and is not stored yet, on any table or board of the page. */
let unsaved = 0;

function onBeforeUnload(event: BeforeUnloadEvent) {
    event.preventDefault();
    // Still what Chrome and Safari read to show the prompt.
    event.returnValue = "";
}

/**
 * Something entered is on its way to being stored: until the function this
 * answers is called, closing or reloading the page asks first. A cell and a
 * card save by themselves, so nothing else on the screen says they have not.
 */
export function trackUnsavedWrite(): () => void {
    if (unsaved++ === 0) window.addEventListener("beforeunload", onBeforeUnload);
    let done = false;
    return () => {
        if (done) return;
        done = true;
        if (--unsaved === 0) window.removeEventListener("beforeunload", onBeforeUnload);
    };
}
