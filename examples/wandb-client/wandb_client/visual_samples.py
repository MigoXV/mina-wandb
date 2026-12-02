"""Small deterministic inputs for the official W&B visual logging APIs."""

from pathlib import Path
from random import Random
import wave

from bokeh.plotting import figure
import numpy as np
from PIL import Image, ImageDraw
import plotly.graph_objects as go
import wandb
from wandb.sdk.data_types.bokeh import Bokeh
from wandb.sdk.artifacts._internal_artifact import InternalArtifact
from wandb.sdk.data_types.table import PartitionedTable

from sample_data import CLASSES, evaluation_note, evaluation_samples, prediction_rows


def visual_samples(run):
    truth, probabilities, train_loss, validation_loss = evaluation_samples(run.id)
    rows = prediction_rows(truth, probabilities)
    confidence = [row[2] for row in rows]
    note = evaluation_note(rows)
    probabilities = np.array(probabilities)
    predictions = probabilities.argmax(axis=1)

    rng = Random(f"{run.id}:media")
    shift = rng.randint(-6, 6)
    background = tuple(value + rng.randint(-8, 8) for value in (24, 49, 73))
    frames = []
    for position in (16, 48, 80, 112):
        left = position + shift
        frame = Image.new("RGB", (160, 96), background)
        draw = ImageDraw.Draw(frame)
        draw.ellipse((left, 25, left + 28, 53), fill="#f4ce79")
        draw.rectangle((0, 72, 160, 96), fill="#6dc4ad")
        frames.append(frame)
    frames[0].save("preview.png")
    frames[0].save("preview.gif", save_all=True, append_images=frames[1:], duration=180, loop=0)
    rate = 8000
    tone = 3000 * np.sin(2 * np.pi * 440 * np.arange(rate // 2) / rate)
    with wave.open("preview.wav", "wb") as audio:
        audio.setparams((1, 2, rate, 0, "NONE", "not compressed"))
        audio.writeframes(tone.astype("<i2").tobytes())
    Path("preview.html").write_text(f"<h2>评估结果</h2><p>{note}</p>", encoding="utf-8")

    mask = np.zeros((96, 160), dtype=np.uint8)
    mask[72:, :] = 1
    annotated_image = wandb.Image(
        "preview.png", caption="程序生成的样本预览",
        boxes={"检测": {"box_data": [{
            "position": {"minX": 16 + shift, "minY": 25, "maxX": 44 + shift, "maxY": 53},
            "domain": "pixel", "class_id": 1, "box_caption": "圆形",
        }], "class_labels": {1: "圆形"}}},
        masks={"分割": {"mask_data": mask, "class_labels": {0: "背景", 1: "地面"}}},
    )
    table_image = wandb.Image("preview.png", caption="预测样本")
    graph = wandb.Graph()
    inputs = graph.add_node(id="input", name="输入", class_name="InputLayer")
    output = graph.add_node(id="output", name="分类器", class_name="Dense", is_output=True)
    graph.add_edge(inputs, output)
    bokeh_plot = figure(title="验证损失", x_axis_label="步数", y_axis_label="损失")
    bokeh_plot.line([1, 2, 3], validation_loss)
    points = np.array([[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1]])
    Path("water.pdb").write_text(
        "HETATM    1  O   HOH A   1       0.000   0.000   0.000  1.00  0.00           O\n"
        "HETATM    2  H1  HOH A   1       0.957   0.000   0.000  1.00  0.00           H\n"
        "HETATM    3  H2  HOH A   1      -0.239   0.927   0.000  1.00  0.00           H\n"
        "CONECT    1    2    3\nEND\n", encoding="ascii",
    )
    partitioned = PartitionedTable("parts")
    partitions = InternalArtifact(f"run-{run.id}-partitioned", "run_table")
    for index, name in enumerate(CLASSES, 1):
        partitions.add(wandb.Table(columns=["类别"], data=[[name]]), f"parts/{index:02d}")
    partitions.add(partitioned, "partitioned")
    run.log_artifact(partitions)
    return {
        "eval/confusion": wandb.plot.confusion_matrix(
            y_true=truth, preds=predictions, class_names=CLASSES,
        ),
        "eval/precision_recall": wandb.plot.pr_curve(np.array(truth), probabilities, labels=CLASSES),
        "eval/roc": wandb.plot.roc_curve(np.array(truth), probabilities, labels=CLASSES),
        "eval/confidence": wandb.Histogram(confidence, num_bins=8),
        "eval/class_counts": wandb.plot.bar(
            wandb.Table(columns=["类别", "样本数"],
                        data=[[name, truth.count(index)] for index, name in enumerate(CLASSES)]), "类别", "样本数",
        ),
        "eval/loss_curve": wandb.plot.line(
            wandb.Table(columns=["步数", "损失"], data=list(enumerate(train_loss, 1))), "步数", "损失",
        ),
        "eval/score_scatter": wandb.plot.scatter(
            wandb.Table(columns=["样本", "置信度"], data=list(enumerate(confidence, 1))), "样本", "置信度",
        ),
        "eval/score_histogram": wandb.plot.histogram(
            wandb.Table(columns=["置信度"], data=[[score] for score in confidence]), "置信度",
        ),
        "eval/split_curves": wandb.plot.line_series(
            xs=[1, 2, 3], ys=[train_loss, validation_loss], keys=["训练", "验证"], xname="步数",
        ),
        "eval/joined_predictions": wandb.JoinedTable(
            wandb.Table(columns=["id", "真实类别"], data=[[1, "猫"], [2, "狗"]]),
            wandb.Table(columns=["id", "预测类别"], data=[[2, "狗"], [3, "鸟"]]), "id",
        ),
        "eval/partitioned": partitioned,
        "eval/predictions": wandb.Table(
            columns=["真实类别", "预测类别", "置信度", "预览"],
            data=[[*row, table_image] for row in rows],
        ),
        "media/images": [wandb.Image(frames[1], caption="程序生成的样本预览")],
        "media/annotated_image": [annotated_image],
        "media/audio": wandb.Audio("preview.wav", caption="440 Hz 测试音"),
        "media/video": wandb.Video("preview.gif", format="gif"),
        "media/html": wandb.Html("preview.html"),
        "media/point_cloud": wandb.Object3D(points, caption="四面体点云"),
        "media/water": wandb.Molecule("water.pdb", caption="水分子"),
        "model/graph": graph,
        "eval/plotly": wandb.Plotly(go.Figure(go.Scatter(x=[1, 2, 3], y=train_loss))),
        "eval/bokeh": Bokeh(bokeh_plot),
        "eval/note": note,
    }
