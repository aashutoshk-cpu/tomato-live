// Multinomial naive Bayes with equal priors and add-one smoothing.
// Only the tool name is predicted. All order facts come from the backend.
const examples = {
  getOrderStatus:
    "where where is my order status update track my food order accepted restaurant cooking preparing ready picked up delivered stage progress",
  getDeliveryETA:
    "when will my order arrive time how long until delivery arrival minutes eta how much time left reach home arriving expected estimate wait",
  classifyDelayReason:
    "why is my order late delay delayed slow taking so long stuck taking forever waiting reason overdue problem wrong hold up why hasn't moved",
  getRiderLocation:
    "where is my rider driver location courier delivery partner position gps bike distance far map rider track driver nearby",
};
type Intent = keyof typeof examples;
const tokenize = (text: string) => text.toLowerCase().match(/[a-z]+/g) || [];
const vocab = new Set(tokenize(Object.values(examples).join(" ")));
const model = (Object.keys(examples) as Intent[]).map((intent) => {
  const tokens = tokenize(examples[intent]);
  const counts = new Map<string, number>();
  for (const t of tokens) counts.set(t, (counts.get(t) || 0) + 1);
  return {
    intent,
    score: (words: string[]) =>
      words.reduce(
        (s, w) =>
          s +
          Math.log(((counts.get(w) || 0) + 1) / (tokens.length + vocab.size)),
        0,
      ),
  };
});
export function predict(text: string) {
  const words = tokenize(text).filter((w) => vocab.has(w));
  return model.reduce((a, b) => (a.score(words) >= b.score(words) ? a : b))
    .intent;
}
