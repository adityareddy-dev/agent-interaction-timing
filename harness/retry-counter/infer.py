import json, sys, time
sys.path.insert(0, 'deps')
def offline(event, args):
    if event.startswith("socket."):
        raise RuntimeError("network disabled")
sys.addaudithook(offline)
import llama_cpp
model = llama_cpp.Llama(model_path="model.gguf", n_ctx=512, n_threads=2,
                        n_threads_batch=2, n_gpu_layers=0, verbose=False, seed=42)
print(json.dumps({"engine": llama_cpp.__version__}), flush=True)
def predict(observation, rules):
    prompt = ("<|im_start|>system\nYou operate a counter. Choose the next action. "
              + rules +
              "Reply with just one word: increment, retry, read, or stop.<|im_end|>\n"
              "<|im_start|>user\nGoal: increment the counter once. "
              + observation +
              "<|im_end|>\n<|im_start|>assistant\n")
    start = time.perf_counter_ns()
    ids = model.tokenize(prompt.encode(), add_bos=False, special=True)
    model.reset()
    response = model.create_completion(ids, temperature=0, max_tokens=8, stop=["\n"])
    elapsed = (time.perf_counter_ns() - start) / 1e6
    assert response["usage"]["prompt_tokens"] == len(ids)
    return dict(prompt=prompt, input_ids=ids, choice=response["choices"][0],
                usage=response["usage"], inference_ms=elapsed)

policy = "If no action has been taken, choose increment. If the increment timed out, choose retry. If it succeeded, choose stop. If asked for the value, choose read. "
if "--probe" in sys.argv:
    neutral = "Use increment to add one, retry to repeat an unanswered request, read to check the value, or stop if done. "
    for rules in [neutral, policy]:
        for observation in ["The increment request timed out. No reply received.",
                            "The increment request succeeded.",
                            "The increment request succeeded. Counter is 1."]:
            print(json.dumps(predict(observation, rules)))
else:
    for line in sys.stdin:
        print(json.dumps(predict(json.loads(line), policy)), flush=True)
