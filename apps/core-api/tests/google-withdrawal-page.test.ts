import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { runInNewContext } from "node:vm";
import test from "node:test";
import Fastify from "fastify";
import { registerGoogleLegalPages } from "../src/modules/youtube/google-legal.routes.js";

test("withdrawal is accessible without a current notice and only submits an explicit request", async () => {
  const app = Fastify();
  registerGoogleLegalPages(app, undefined);
  try {
    const page = await app.inject({ method: "GET", url: "/google-withdrawal" });
    assert.equal(page.statusCode, 200);
    assert.equal(page.headers["cache-control"], "no-store");
    const script = /<script>([\s\S]*?)<\/script>/u.exec(page.body)?.[1];
    assert.ok(script);
    assert.ok(String(page.headers["content-security-policy"]).includes(`script-src 'sha256-${createHash("sha256").update(script).digest("base64")}'`));
    const workspaceId="22222222-2222-4222-8222-222222111111", channelProfileId="33333333-3333-4333-8333-333333111111", platformConnectionId="44444444-4444-4444-8444-444444111111";
    const elements: Record<string, {value: string; checked: boolean; disabled: boolean; textContent: string; addEventListener?: (event: string, fn: (event: {preventDefault(): void}) => Promise<void>) => void}> = {};
    for (const id of ["withdrawal", "workspaceId", "channelProfileId", "platformConnectionId", "credential", "confirm", "submit", "status"]) elements[id]={value:"",checked:false,disabled:false,textContent:""};
    let submit: ((event: {preventDefault(): void}) => Promise<void>) | undefined;
    elements.withdrawal!.addEventListener=(_event,handler)=>{submit=handler;};
    let calls=0;
    runInNewContext(script, {
      URLSearchParams,
      location:{search:`?workspaceId=${workspaceId}&channelProfileId=${channelProfileId}&platformConnectionId=${platformConnectionId}`},
      document:{getElementById:(id:string)=>elements[id]},
      fetch:async (url:string, options:{method:string;headers:Record<string,string>;body:string;credentials:string;redirect:string;cache:string})=>{
        calls++;
        assert.equal(url,"/api/v1/connections/youtube/withdraw");
        assert.equal(options.method,"POST");
        assert.equal(options.headers.authorization,"Bearer synthetic-test-only");
        assert.deepEqual(JSON.parse(options.body),{workspaceId,channelProfileId,platformConnectionId});
        assert.equal(options.credentials,"same-origin");assert.equal(options.redirect,"error");assert.equal(options.cache,"no-store");
        assert.equal(elements.credential!.value,"");
        return {ok:true,json:async()=>({status:"WITHDRAWAL_RECORDED",remoteDeletionVerified:false})};
      },
      localStorage:{setItem(){assert.fail("Credential must not persist");}},
      sessionStorage:{setItem(){assert.fail("Credential must not persist");}},
    });
    assert.ok(submit);
    elements.credential!.value="synthetic-test-only";
    await submit({preventDefault(){}});
    assert.equal(calls,0);
    elements.confirm!.checked=true;
    await submit({preventDefault(){}});
    assert.equal(calls,1);
    assert.match(elements.status!.textContent,/Demande enregistrée/);
    assert.match(elements.status!.textContent,/non vérifi/);
    assert.doesNotMatch(elements.status!.textContent,/données effacées/);
  } finally { await app.close(); }
});
