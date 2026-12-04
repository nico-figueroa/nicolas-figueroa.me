// Utility functions for managing and displaying fit assessment progress messages

// Messages displayed during the fit assessment process to indicate progress and context
export const FIT_PROGRESS_MESSAGES = [
  "Putting the job description under the evidence microscope.",
  "Looking beyond keywords. Context deserves a seat at the table.",
  "Keeping the perks in the perks lane.",
  "Connecting career chapters to the role ahead.",
  "Giving transferable skills their moment in the spotlight.",
  "Checking the receipts: portfolio evidence matters.",
  "Separating must-haves from nice-to-haves.",
  "Making room for equivalent experience, not just identical wording.",
  "Keeping higher qualifications from getting lost in translation.",
  "Letting the projects do some of the talking.",
  "Giving technical skills and people skills their own lanes.",
  "Keeping industry experience distinct from engineering capability.",
  "Reading between the lines, without inventing new ones.",
  "Trading keyword bingo for an evidence-based conversation.",
  "Keeping the assessment grounded, even when the job title aims high.",
  "Looking for the story behind the skill list.",
  "Leaving the crystal ball out of the hiring conversation.",
  "Checking where experience connects and where questions remain.",
  "Making sure the benefits package does not become a qualification.",
  "Giving practical problem-solving its due.",
  "Looking for substance beneath the buzzwords.",
  "Keeping the confidence in the evidence, not in guesswork.",
  "Taking a thoughtful look. Good comparisons deserve a little patience.",
  "Still working on the assessment. Thanks for giving the evidence some airtime.",
];

// Waiting copy for The Guide; like Fit's, it is not a claim of measurable backend progress.
export const GUIDE_PROGRESS_MESSAGES = [
  "Searching the portfolio for the most relevant sources.",
  "Flipping through project notes and case studies.",
  "Matching your question to documented experience.",
  "Gathering evidence before writing a single word.",
  "Checking which sources actually answer the question.",
  "Keeping the answer anchored to cited material.",
  "Skipping the guesswork and sticking to the record.",
  "Connecting career chapters that relate to your question.",
  "Weighing projects, credentials and outcomes.",
  "Looking for the story behind the facts.",
  "Leaving out the embellishments, keeping the substance.",
  "Lining up references so you can verify the details.",
  "Drafting a clear answer from the selected evidence.",
  "Making sure every claim has a source to stand on.",
  "Almost there. Good answers deserve a little patience.",
  "Still working. Thanks for giving the evidence some airtime.",
];

// Starts rotating progress updates, calling the provided update function with messages at regular intervals
// Returns a function to stop the progress updates
export function startFitProgress(
  update,
  initialMessage,
  messages = FIT_PROGRESS_MESSAGES,
) {
  update(initialMessage);
  let index = 0;
  const timer = setInterval(() => {
    update(messages[index]);
    index = (index + 1) % messages.length;
  }, 3000);
  return () => clearInterval(timer);
}
