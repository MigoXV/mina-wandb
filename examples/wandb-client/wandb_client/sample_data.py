"""Reproducible variation for the automatic fixture's evaluation samples."""

from random import Random


CLASSES = ["猫", "狗", "鸟"]


def evaluation_samples(run_id):
    rng = Random(f"{run_id}:evaluation")
    truth = [0, rng.randrange(len(CLASSES)), 1, 1, 2, 2]
    probabilities = []
    for baseline in (
        (.85, .10, .05), (.36, .54, .10), (.15, .75, .10),
        (.10, .80, .10), (.12, .08, .80), (.15, .41, .44),
    ):
        scores = [value + rng.uniform(-.04, .04) for value in baseline]
        total = sum(scores)
        probabilities.append([score / total for score in scores])

    train_loss = [round(value * rng.uniform(.92, 1.08), 6) for value in (1.0, .5, .3)]
    validation_loss = [round(value * rng.uniform(.92, 1.08), 6) for value in (1.2, .7, .4)]
    return truth, probabilities, train_loss, validation_loss


def prediction_rows(truth, probabilities):
    return [
        [CLASSES[actual], CLASSES[max(range(len(scores)), key=scores.__getitem__)], round(max(scores), 6)]
        for actual, scores in zip(truth, probabilities)
    ]


def evaluation_note(rows):
    correct = sum(actual == predicted for actual, predicted, _ in rows)
    return f"{len(rows)} 条样本，{correct} 条预测正确。"
