import { expect, it } from "vitest";
import { completeLocalCommand, nameSlot } from "./completeLocalCommand";

// Marker denotes a UTF-16 cursor position before and after the edit.
function complete(input: string) {
  const cursor = input.indexOf("|");
  const result = completeLocalCommand(input.replace("|", ""), cursor, ["pods", "po", "svc", "persistentvolumes", "persistentvolumeclaims"]);
  return { text: result.line.slice(0, result.cursor) + "|" + result.line.slice(result.cursor), options: result.options };
}

it.each([
  ["ku|", "kubectl |"], ["help|", "help |"], ["helm get v|", "helm get values |"], ["helm st|", "helm status |"], ["h get v|", "h get values |"], ["kubectl g|", "kubectl get |"],
  ["k help g|", "k help get |"], ["k -n team g|", "k -n team get |"],
  ["k li|", "k list |"], ["k desc|", "k describe |"],
  ["k list --selector app=test sv|", "k list --selector app=test svc |"], ["k describe pod|/demo", "k describe pods|/demo"],
  ["k list --field-s|", "k list --field-selector |"], ["k log --pre|", "k log --previous |"],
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
  expect(complete("he|")).toEqual({ text: "hel|", options: ["helm", "help"] });
  expect(complete("helm list -o |").options).toEqual(["json", "yaml"]);
  expect(complete("k get pe| -w")).toEqual({ text: "k get persistentvolume| -w", options: ["persistentvolumeclaims", "persistentvolumes"] });
  expect(complete("k get pe|rsistentvolumes -w").text).toBe("k get persistentvolume|s -w");
  expect(complete("k get po|")).toEqual({ text: "k get po|", options: ["po", "pods"] });
  expect(complete("k get -o |").options).toEqual(["json", "name", "wide", "yaml"]);
});

it.each(["k version -o wi|", "k list --selector app|", "k log po|", "k describe pods de|", "rm |", "help |", "k delete |", "k __complete |", "k get crd|", "k get --raw=|", "k get -o go-template|", "k get pods my-|", "k get --namespace=de|", "k get -n de|", "k get pod/de|", "k get -- -w|"])("does not invent a completion for %s", input => {
  expect(complete(input)).toEqual({ text: input, options: [] });
});
