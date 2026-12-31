import { createSillyTavernGenerationInvocationAdapter } from "./conversation-memory-sillytavern-adapter.js";

export function createGenerationPromptRegistrationMutex() {
    let tail = Promise.resolve();
    return Object.freeze({
        async run(request, callback) {
            const previous = tail;
            let release;
            tail = new Promise(resolve => { release = resolve; });
            await previous.catch(() => {});
            try {
                if (!request?.isActive?.()) return false;
                return await callback();
            } finally {
                release();
            }
        }
    });
}

export function createFictionLabGenerateInterceptor({
    getContext,
    getStorage,
    resolveBlueprint,
    toastr = globalThis.toastr,
    onReady,
    invocationTimeoutMs = 180000
}) {
    const invocationAdapter = createSillyTavernGenerationInvocationAdapter({ getContext });
    const promptRegistrationMutex = createGenerationPromptRegistrationMutex();

    return async function functionLabGenerateInterceptor(chat, contextSize, abort, type) {
        const invocation = invocationAdapter.begin({ chat, type, abort });
        // The real host callback contract is required for managed generation.
        // If it is absent, do not attempt partial prompt work.
        if (!invocation) return;

        const request = {
            invocationId: invocation.id,
            chat: invocation.chat,
            type: invocation.type,
            ownsChat: invocation.ownsChat,
            isCurrent: invocation.isCurrent,
            reject: invocation.reject,
            signal: invocation.signal,
            isActive: () => !invocation.signal.aborted && invocation.isCurrent() && invocation.ownsChat(chat),
            runPromptRegistration: callback => promptRegistrationMutex.run(request, callback)
        };

        try {
            const context = getContext();
            if (!request.isCurrent()) {
                request.reject();
                return;
            }
            if (context?.chatMetadata?.functionlabScenarioDetached === true) return;

            const binding = context?.chatMetadata?.functionlabScenarioBinding;
            let hostCard = context?.characters?.[context?.characterId];
            if (!binding && hostCard?.shallow && typeof context?.unshallowCharacter === "function") {
                try {
                    await context.unshallowCharacter(context.characterId);
                    hostCard = context?.characters?.[context?.characterId];
                } catch {
                    // An unresolved Host Card is not a FictionLab binding.
                }
            }
            if (!request.isCurrent()) {
                request.reject();
                return;
            }

            const cardBinding = hostCard?.data?.extensions?.fictionlab;
            // Ordinary SillyTavern chats are outside FictionLab's scope. A Host Card
            // binding also marks a branched/renamed chat as FictionLab-owned when
            // metadata was reset.
            const cardBlueprintId = cardBinding?.blueprintId ?? cardBinding?.scenarioId;
            // Older Host Cards without a content hash are deliberately unbound.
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

            if (!request.isCurrent()) {
                request.reject();
                return;
            }
            if (!resolution?.source) {
                const message = resolution?.error
                    || "The FictionLab scenario bound to this chat could not be loaded. Please re-import this scenario.";
                console.error("[FictionLab] " + message);
                try {
                    toastr?.error?.(message, "FictionLab scenario unavailable");
                } catch (toastError) {
                    console.error("[FictionLab] Could not display scenario error toast:", toastError);
                }
                request.reject();
                return;
            }

            const timeoutMs = Number.isFinite(invocationTimeoutMs) && invocationTimeoutMs > 0
                ? Math.floor(invocationTimeoutMs) : 180000;
            let timeoutHandle;
            const onReadyPromise = Promise.resolve().then(() =>
                onReady(resolution.source, context, chat, contextSize, abort, type, request));
            const timeoutPromise = new Promise(resolve => {
                timeoutHandle = setTimeout(() => resolve({ timedOut: true }), timeoutMs);
            });
            try {
                const outcome = await Promise.race([
                    onReadyPromise.then(value => ({ value })),
                    timeoutPromise
                ]);
                if (outcome?.timedOut) {
                    request.reject(new Error("FictionLab generation interceptor timed out."));
                    return;
                }
                return outcome?.value;
            } catch (error) {
                // The host catches interceptor exceptions and otherwise keeps
                // dispatching. Reject explicitly before rethrowing so this
                // invocation cannot continue with a partially prepared prompt.
                request.reject(error);
                throw error;
            } finally {
                clearTimeout(timeoutHandle);
            }
        } finally {
            invocation.close();
        }
    };
}
