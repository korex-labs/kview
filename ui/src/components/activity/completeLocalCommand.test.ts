import { expect, it } from "vitest";
import { completeLocalCommand, nameSlot } from "./completeLocalCommand";

it.each(["h status ", "helm history sh", "h get values ", "h get notes ", "h get hooks ", "h get manifest ", "h compare values --from 1 --to 2 "])("looks up Helm releases for %s", line => {
  expect(nameSlot(line, line.length, "blue")?.resource).toBe("helm:release");
});
it.each(["h list ", "h status shop ", "h get values -n green s", "h status s -n green", "h history -n ", "h status --revision "])("skips release lookup for %s", line => {
  expect(nameSlot(line, line.startsWith("h status s -n") ? "h status s".length : line.length, "blue")).toBeUndefined();
});

// Marker denotes a UTF-16 cursor position before and after the edit.
function complete(input: string, namespace?: string) {
  const cursor = input.indexOf("|");
  if (cursor < 0) throw new Error("Missing cursor marker");
  const line = input.slice(0, cursor) + input.slice(cursor + 1);
  const result = completeLocalCommand(line, cursor, ["pods", "po", "svc", "persistentvolumes", "persistentvolumeclaims"], [], namespace);
  return { text: result.line.slice(0, result.cursor) + "|" + result.line.slice(result.cursor), options: result.options };
}

it.each([
  ["h get ma|", "h get manifest |"], ["h compare v|", "h compare values |"],
  ["h compare values app --from 1 --t|", "h compare values app --from 1 --to |"],
  ["h list --failed --rev|", "h list --failed --reverse |"],
  ["h get hooks app --rev|", "h get hooks app --revision |"],
  ["helm li|", "helm list |"], ["h hi|", "h history |"],
  ["h -n b|", "h -n blue |"], ["helm list --namespace=b|", "helm list --namespace=blue |"],
  ["helm get -n blue v|", "helm get -n blue values |"],
  ["h status app -o j|", "h status app -o json |"],
  ["helm get values app --output=y|", "helm get values app --output=yaml |"],
])("completes catalog Helm forms and selected namespace: %s", (input, text) => {
  expect(complete(input, "blue")).toEqual({ text, options: [] });
});

it.each(["h list extra |", "helm list extra -|", "helm get manifest app --out|", "h history app -m|", "h get values x --revision |", "h -A li|", "h get values app extra -|",
  "helm --namespace=other st|", "h -o template li|", "h install -|", "helm get values po extra |"])(
  "does not suggest unsupported Helm arguments or Kubernetes names: %s", input => {
    expect(complete(input, "blue")).toEqual({ text: input, options: [] });
    expect(nameSlot(input.slice(0, -1), input.length - 1)).toBeUndefined();
  });

it.each([
  ["ku|", "kubectl |"], ["help|", "help |"], ["helm get v|", "helm get values |"], ["helm st|", "helm status |"], ["h get v|", "h get values |"], ["kubectl g|", "kubectl get |"],
  ["k help g|", "k help get |"], ["k -n team g|", "k -n team get |"],
  ["k li|", "k list |"], ["k desc|", "k describe |"],
  ["k list --selector app=test sv|", "k list --selector app=test svc |"], ["k describe pod|/demo", "k describe pods|/demo"],
  ["k list --field-s|", "k list --field-selector |"], ["k log --prev|", "k log --previous |"],
  ["k logs --tail|", "k logs --tail |"], ["k events --typ|", "k events --types |"],
  ["k api-res|", "k api-resources |"], ["k api-vers|", "k api-versions |"],
  ["k get pod|", "k get pods |"], ["k get sv|", "k get svc |"],
  ["k get --no-h|", "k get --no-headers |"], ["k get pods -A|", "k get pods -A |"],
  ["k get -o j|", "k get -o json |"], ["k get pods --output=y|", "k get pods --output=yaml |"],
  ["k get --watch=f|", "k get --watch=false |"], ["k get -o wide sv|", "k get -o wide svc |"],
  [" k  g|et  pods", " k  get | pods"], ["k get --out|put=json", "k get --output|=json"],
  ["k get pod|/demo -w", "k get pods|/demo -w"], ["k get pods 🚀 -o j|unk -w", "k get pods 🚀 -o json |-w"],
])("commits %s without damaging following arguments", (input, text) => {
  expect(complete(input)).toEqual({ text, options: [] });
});

it.each([
  ["k get pods alpha b", "pods"], ["k list pods/alpha services/b", "services"],
  ["k describe svc b", "svc"], ["k rollout status deployment/b", "deployment"],
  ["k wait --for=create pod b", "pod"], ["k top pod b", "pods"],
])("looks up the resource at the object-name position in %s", (line, resource) => {
  expect(nameSlot(line, line.length)?.resource).toBe(resource);
});

it("lists ambiguous matches and inserts only a shared extension", () => {
  expect(complete("|").options).toEqual(["h", "helm", "help", "k", "kubectl"]);
  expect(complete("k log --pre|").options).toEqual(["--prefix", "--previous"]);
  expect(complete("he|")).toEqual({ text: "hel|", options: ["helm", "help"] });
  expect(complete("k rollout history deploy/web -o |").options).toEqual(["json", "yaml"]);
  expect(complete("helm list -o |").options).toEqual(["json", "yaml"]);
  expect(complete("k get pe| -w")).toEqual({ text: "k get persistentvolume| -w", options: ["persistentvolumeclaims", "persistentvolumes"] });
  expect(complete("k get pe|rsistentvolumes -w").text).toBe("k get persistentvolume|s -w");
  expect(complete("k get po|")).toEqual({ text: "k get po|", options: ["po", "pods"] });
  expect(complete("k get -o |").options).toEqual(["json", "name", "wide", "yaml"]);
});

it.each(["k version -o wi|", "k list --selector app|", "k log po|", "k describe pods de|", "rm |", "help |", "k delete |", "k __complete |", "k get crd|", "k get --raw=|", "k get -o go-template|", "k get pods my-|", "k get --namespace=de|", "k get -n de|", "k get pod/de|", "k get -- -w|"])("does not invent a completion for %s", input => {
  expect(complete(input)).toEqual({ text: input, options: [] });
});
