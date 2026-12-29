// Test-only executable. Receives the same CLI arguments and JSONL streams as Codex.
using System;
using System.Linq;
using System.Threading;
using System.Web.Script.Serialization;
class Fixture {
  static JavaScriptSerializer json = new JavaScriptSerializer();
  static void Send(object item) {Console.WriteLine(json.Serialize(item));}
  static void Main(string[] args) {
    if(args[0]=="app-server") {
      Console.ReadLine();
      Send(new {id=1,result=new {}});
      Console.ReadLine(); Console.ReadLine();
      var effort=new[]{new {reasoningEffort="low"},new {reasoningEffort="medium"},new {reasoningEffort="high"},new {reasoningEffort="xhigh"}};
      Send(new {id=2,result=new {data=new[]{
        new {id="swift",description="Fast and affordable model for easier tasks.",isDefault=false,supportedReasoningEfforts=effort},
        new {id="deep",description="Most capable model",isDefault=true,supportedReasoningEfforts=effort}
      }}});
      return;
    }
    Console.InputEncoding = new System.Text.UTF8Encoding(false);
    var prompt=Console.In.ReadToEnd();
    if (args[0]!="exec" || args.Last()!="-" || !args.Contains("--output-schema")
        || !args.Contains("--ignore-user-config") || !args.Contains("read-only")) Environment.Exit(2);
    Send(new {type="turn.started"});
    object result;
    bool planner=args.Any(a => a.EndsWith("planner.json"));
    if(prompt.Contains("Routing fixture")) {
      bool recovered=prompt.Contains("Verified result");
      bool mismatch=prompt.Contains("Simulated discrepancy");
      bool missing=prompt.Contains("Missing resource");
      bool retry=prompt.Contains("Replacement read");
      bool repair=prompt.Contains("Reconcile evidence");
      string target=planner?(mismatch && !recovered?"high":"medium"):(repair?"medium":"low");
      if(!args.Contains("model_reasoning_effort=\""+target+"\"")) Environment.Exit(8);
      if(planner) {
        if(recovered) result=new {action="complete",summary="Reviewed",assignments=new object[0]};
        else result=new {action="assign",waitForBatch=false,summary="Dispatch",
          assignments=new[]{new {role="Verifier",owns=new string[0],
            task=mismatch?"Reconcile evidence":missing?"Replacement read":"First read",
            workload=new {difficulty="routine",reasoning="direct",verification="objective",visual=false,highImpact=false,
                          reason="One comparison",retryOf=mismatch?"W2":missing?"W1":""}}}};
      } else {
        if(!repair && !args.Contains("swift")) Environment.Exit(9);
        result=new {status=repair?"done":"blocked",blocker=repair?"none":retry?"verification":"input",
          summary=repair?"Verified result":retry?"Simulated discrepancy":"Missing resource",artifacts=new string[0]};
      }
    } else if(planner) {
      if(prompt.Contains("Proof fixture")) {
        if(prompt.Contains("Reviewed the draft") && prompt.Contains("Use the update"))
          result=new {action="complete",summary="Verified updated brief",assignments=new object[0]};
        else
          result=new {action="assign",waitForBatch=true,summary="Waiting for proof.",
            assignments=new[]{new {role="Copy editor",task="Verify input",inputs=new[]{"notes.txt"},owns=new string[0],workload=new {difficulty="routine",highImpact=false,visual=false,retryOf="",reason="Exact input"}}}};
      } else if(prompt.Contains("New editorial pass") && !prompt.Contains("Checked the revision")) {
        // A real planner may refer to an earlier completed assignment when asked for revisions.
        result=new {action="assign",waitForBatch=true,summary="Revision for the earlier editor.",
          assignments=new []{
            new {role="Copy editor",task="Revise the draft",owns=new string[0],workload=new {difficulty="routine",highImpact=false,visual=false,retryOf="W1",reason="New editorial pass"}}
          }};
      } else if(prompt.Contains("Reviewed the draft") && prompt.Contains("Validated the figures")) {
        result=new {action="complete",summary="Draft and figures are ready for central review.",assignments=new object[0]};
      } else if(prompt.Contains("Hold for review")) {
        result=new {action="ask",summary="Which version should we use?",assignments=new object[0]};
      } else if(prompt.Contains("Reviewed the draft") || prompt.Contains("Validated the figures") || prompt.Contains("\"running\":[{")) {
        result=new {action="wait",summary="The editorial and data reviews are underway. I will combine the results into one release checklist.",assignments=new object[0]};
      } else {
        result=new {action="assign",waitForBatch=true,summary="Two independent reviews are underway. I will combine the editorial notes and the figures into one release checklist.",
          assignments=new []{
            new {role="Copy editor",task="Check the launch brief for clarity and tone.",owns=new string[0],workload=new {difficulty="routine",highImpact=false,visual=false,retryOf="",reason="Single draft review"}},
            new {role="Data reviewer",task="Verify the figures in the quarterly tables.",owns=new string[0],workload=new {difficulty="complex",highImpact=false,visual=false,retryOf="",reason="Cross-check multiple source tables"}}
          }};
      }
    } else {
      if(prompt.Contains("Proof fixture") && !prompt.Contains("S\u00e3o Paulo")) Environment.Exit(4);
      var expected=prompt.Contains("Copy editor")?"swift":"deep";
      var level=expected=="swift"?"low":"high";
      if(!args.Contains(expected)||!args.Contains("model_reasoning_effort=\""+level+"\"")) Environment.Exit(3);
      Thread.Sleep((prompt.Contains("Long fixture") || prompt.Contains("quarterly release"))?45000:1750);
      result=new {status="done",summary=prompt.Contains("New editorial pass")?"Checked the revision":prompt.Contains("Copy editor")?"Reviewed the draft":"Validated the figures",artifacts=new string[0]};
    }
    Send(new {type="item.completed",item=new {type="agent_message",text=json.Serialize(result)}});
    Send(new {type="turn.completed",usage=new {input_tokens=987,cached_input_tokens=512,output_tokens=166,reasoning_output_tokens=50}});
  }
}
