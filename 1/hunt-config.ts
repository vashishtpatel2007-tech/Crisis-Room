export type ClueSetup = {
  title?: string;
  question: string;
  answer: string;
  alternateAnswers?: string[];
  resourceKey?: string;
  resourceUrl?: string;
};

export function validateQuestions(questions: ClueSetup[]): ClueSetup[] {
  if (questions.length < 1 || questions.length > 100) {
    throw new Error('Save between 1 and 100 questions.');
  }
  return questions.map((question, index) => {
    const label = `Q${index + 1}`;
    const text = question.question.trim();
    const answer = question.answer.trim();
    const alternateAnswers = (question.alternateAnswers ?? []).map(value => value.trim());
    const resourceUrl = question.resourceUrl?.trim();
    if (!text || text.length > 8000 || !answer || answer.length > 4000) {
      throw new Error(`${label} needs a question and a correct answer.`);
    }
    if (alternateAnswers.length > 20 || alternateAnswers.some(value => !value || value.length > 4000)) {
      throw new Error(`${label} has an empty or invalid alternate answer.`);
    }
    if (resourceUrl) {
      let url: URL | undefined;
      try { url = new URL(resourceUrl); } catch { /* Checked below. */ }
      if (!url || !['https:', 'http:'].includes(url.protocol) || resourceUrl.length > 2048) {
        throw new Error(`${label} needs a valid Drive or resource link.`);
      }
    } else if (!question.resourceKey) {
      throw new Error(`${label} needs a Drive or resource link.`);
    }
    return {
      question: text,
      answer,
      alternateAnswers,
      ...(question.title && { title: question.title }),
      ...(resourceUrl ? { resourceUrl } : { resourceKey: question.resourceKey }),
    };
  });
}
