export function createFunctionLabGenerateInterceptor({
    getContext,
    getStorage,
    resolveBlueprint,
    toastr = globalThis.toastr,
    onReady
}) {
    return async function functionLabGenerateInterceptor(chat, contextSize, abort, type) {
        const context = getContext();
        const binding = context?.chatMetadata?.functionlabScenarioBinding;
        // Ordinary SillyTavern chats are outside FunctionLab's scope.
        if (!binding) return;
        let resolution;
        try {
            resolution = await resolveBlueprint(context, getStorage());
        } catch (error) {
            resolution = {
                source: null,
                error: `Could not load the bound FunctionLab scenario: ${error?.message || error}. Please re-import this scenario.`
            };
        }
        if (!resolution?.source) {
            const message = resolution?.error
                || "The FunctionLab scenario bound to this chat could not be loaded. Please re-import this scenario.";
            console.error("[FunctionLab] " + message);
            try { toastr?.error?.(message, "FunctionLab scenario unavailable"); }
            catch (toastError) { console.error("[FunctionLab] Could not display scenario error toast:", toastError); }
            if (typeof abort === "function") abort(true);
            return;
        }
        return onReady(resolution.source, context, chat, contextSize, abort, type);
    };
}
