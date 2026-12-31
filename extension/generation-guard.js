export function createFictionLabGenerateInterceptor({
    getContext,
    getStorage,
    resolveBlueprint,
    toastr = globalThis.toastr,
    onReady
}) {
    let invocationEpoch = 0;
    const chatKey = context => {
        const chat = String(context?.chatId ?? context?.chatMetadata?.chatId ?? context?.groupId ?? context?.characterId ?? "active-chat");
        const branch = typeof context?.chatMetadata?.integrity === "string" ? context.chatMetadata.integrity : "";
        return chat + "::" + branch;
    };
    return async function functionLabGenerateInterceptor(chat, contextSize, abort, type) {
        const requestEpoch = ++invocationEpoch;
        const context = getContext();
        const capturedChatKey = chatKey(context);
        const isCurrent = () => requestEpoch === invocationEpoch && capturedChatKey === chatKey(getContext());
        if (context?.chatMetadata?.functionlabScenarioDetached === true) return;
        const binding = context?.chatMetadata?.functionlabScenarioBinding;
        let hostCard = context?.characters?.[context?.characterId];
        if (!binding && hostCard?.shallow && typeof context?.unshallowCharacter === "function") {
            try { await context.unshallowCharacter(context.characterId); hostCard = context?.characters?.[context?.characterId]; }
            catch { /* unresolved card binding is treated as an ordinary chat */ }
        }
        if (!isCurrent()) return;
        const cardBinding = hostCard?.data?.extensions?.fictionlab;
        // Ordinary SillyTavern chats are outside FictionLab's scope. A Host Card binding
        // also marks a branched/renamed chat as FictionLab-owned when metadata was reset.
        const cardBlueprintId = cardBinding?.blueprintId ?? cardBinding?.scenarioId;
        // Older Host Cards may contain only a scenario identifier. Without a
        // content hash they are not a resolvable binding and must behave as plain chats.
        if (!binding && !(cardBlueprintId && cardBinding?.contentHash)) return;
        let resolution;
        try {
            resolution = await resolveBlueprint(context, getStorage());
        } catch (error) {
            resolution = {
                source: null,
                error: `Could not load the bound FictionLab scenario: ${error?.message || error}. Please re-import this scenario.`
            };
        }
        if (!isCurrent()) return;
        if (!resolution?.source) {
            const message = resolution?.error
                || "The FictionLab scenario bound to this chat could not be loaded. Please re-import this scenario.";
            console.error("[FictionLab] " + message);
            try { toastr?.error?.(message, "FictionLab scenario unavailable"); }
            catch (toastError) { console.error("[FictionLab] Could not display scenario error toast:", toastError); }
            if (typeof abort === "function") abort(true);
            return;
        }
        return onReady(resolution.source, context, chat, contextSize, abort, type, { requestEpoch, chatKey: capturedChatKey, isCurrent });
    };
}
