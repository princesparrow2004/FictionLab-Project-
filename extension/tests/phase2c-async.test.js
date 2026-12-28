import test from "node:test";
import assert from "node:assert/strict";
import {
    createInitialState, evaluateScenario, evaluateScenarioAsync,
    getResolvedEvaluationIndex
} from "../lore-engine.js";

const publicKeys = ["activated","concealed","trace","counts","mode","futureLoreMode","dateGatingActive","currentStoryDate","currentStoryDateSource"];

test("evaluateScenario remains synchronous and preserves its enumerable public result contract", () => {
    const result = evaluateScenario({lorePieces:[{id:"a",title:"Alpha"}]}, "", createInitialState("chat"));
    assert.equal(typeof result.then, "undefined");
    assert.deepEqual(Object.keys(result), publicKeys);
    assert.equal(getResolvedEvaluationIndex(result) !== null, true);
    assert.equal(Object.keys(result).includes("resolvedIndex"), false);
});

test("async evaluation reuses the exact frozen index, combines candidates, and keeps the highest similarity", async () => {
    const source = {lorePieces:[
        {id:"alpha",title:"Alpha",sourceIndex:4},
        {id:"beta",title:"Beta",sourceIndex:2}
    ]};
    const state = createInitialState("chat");
    const baseline = evaluateScenario(source,"",state);
    const expectedIndex = getResolvedEvaluationIndex(baseline);
    let providerIndex;
    const result = await evaluateScenarioAsync(source,"",state,{
        semanticCandidates:[
            {id:"alpha",similarity:0.61},
            {id:"alpha",similarity:0.72},
            {id:"beta",similarity:0.4},
            {id:"missing",similarity:0.99},
            {id:"beta",similarity:Infinity}
        ],
        semanticProvider: async ({index}) => {
            providerIndex = index;
            assert.equal(index,expectedIndex);
            assert.equal(Object.isFrozen(index),true);
            assert.equal(Object.isFrozen(index.byId),true);
            assert.throws(()=>{ index.byId.alpha = 99; }, TypeError);
            return [{id:"alpha",similarity:0.91},{id:"beta",similarity:0.3},{id:"bad",similarity:2}];
        }
    });
    assert.equal(providerIndex,expectedIndex);
    assert.deepEqual(result.activated.map(piece=>piece.id),["alpha","beta"]);
    assert.equal(result.activated.find(piece=>piece.id==="alpha").score,95);
    assert.equal(result.activated.find(piece=>piece.id==="beta").score,70);
    assert.deepEqual(result.activated[0].matchedBy,["semantic"]);
    assert.equal(indexValue(expectedIndex,"alpha"),0);
});

function indexValue(index,id) {
    return index.byId[id];
}

test("provider throws and rejects are ignored without changing the synchronous baseline", async () => {
    const source = {lorePieces:[{id:"a",title:"A"}]};
    const state = createInitialState("chat");
    const baseline = evaluateScenario(source,"",state);
    const thrown = await evaluateScenarioAsync(source,"",state,{semanticCandidates:[{id:"a",similarity:0.8}],semanticProvider(){throw new Error("provider unavailable");}});
    const rejected = await evaluateScenarioAsync(source,"",state,{semanticProvider:async()=>{throw new Error("provider rejected");}});
    assert.deepEqual(thrown.activated.map(piece=>piece.id),["a"]);
    assert.deepEqual(rejected.activated,baseline.activated);
    assert.equal(rejected.counts.activated,baseline.counts.activated);
});

test("semantic candidates obey smart activation, hidden discovery, and date/event gates", async () => {
    const source = {lorePieces:[
        {id:"disabled",title:"Disabled",smartActivation:false},
        {id:"hidden",title:"Hidden",hidden:true},
        {id:"future",title:"Future",triggers:["2035-01-01"]},
        {id:"past",title:"Past",triggers:["2020-01-01"]},
        {id:"future-news",title:"News: 2035-02-01",type:"event",triggers:["news context"]},
        {id:"past-event",title:"Past event",type:"event",triggers:["2020-02-01"]}
    ]};
    const state = {...createInitialState("chat"),currentStoryDate:"2030-01-01"};
    const candidates = source.lorePieces.map(piece=>({id:piece.id,similarity:0.9}));
    const result = await evaluateScenarioAsync(source,"news context",state,{semanticCandidates:candidates});
    const activatedIds = result.activated.map(piece=>piece.id);
    assert.equal(activatedIds.includes("disabled"),false);
    assert.equal(activatedIds.includes("hidden"),false);
    assert.equal(activatedIds.includes("future"),false);
    assert.equal(activatedIds.includes("past"),false);
    assert.equal(activatedIds.includes("future-news"),false);
    assert.equal(activatedIds.includes("past-event"),false);
});

test("semantic provenance merges into concealed records without revealing them, and semantic parents do not expand links", async () => {
    const source = {lorePieces:[
        {id:"future-news",title:"News: 2035-02-01",type:"event",triggers:["breaking update"]},
        {id:"semantic-parent",title:"Parent",linkedPieces:["linked-child"]},
        {id:"linked-child",title:"Child"}
    ]};
    const state = {...createInitialState("chat"),currentStoryDate:"2030-01-01"};
    const baseline = evaluateScenario(source,"breaking update",state);
    assert.deepEqual(baseline.concealed.map(piece=>piece.id),["future-news"]);
    const result = await evaluateScenarioAsync(source,"breaking update",state,{
        semanticCandidates:[{id:"future-news",similarity:0.99},{id:"semantic-parent",similarity:0.95}]
    });
    const concealed = result.concealed.find(piece=>piece.id==="future-news");
    assert.ok(concealed);
    assert.deepEqual(concealed.matchedBy,["trigger","semantic"]);
    assert.deepEqual(concealed.activationSource,{type:"trigger",trigger:"breaking update",messageIndex:0});
    assert.equal(result.activated.some(piece=>piece.id==="semantic-parent"),true);
    assert.equal(result.activated.some(piece=>piece.id==="linked-child"),false);
});

test("semantic-only activation sorts by score then sourceIndex with input-position fallback", async () => {
    const source = {lorePieces:[
        {id:"later",title:"Later",sourceIndex:8},
        {id:"earlier",title:"Earlier",sourceIndex:2},
        {id:"fallback",title:"Fallback"}
    ]};
    const result = await evaluateScenarioAsync(source,"",createInitialState("chat"),{
        semanticCandidates:[{id:"later",similarity:0.5},{id:"earlier",similarity:0.5},{id:"fallback",similarity:0.5}]
    });
    assert.deepEqual(result.activated.map(piece=>piece.id),["earlier","fallback","later"]);
});
