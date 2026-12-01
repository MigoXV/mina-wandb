"""Small deterministic inputs for the official W&B visual logging APIs."""

from pathlib import Path
import wave

from bokeh.plotting import figure
import numpy as np
from PIL import Image, ImageDraw
import plotly.graph_objects as go
import wandb
from wandb.sdk.data_types.bokeh import Bokeh
from wandb.sdk.artifacts._internal_artifact import InternalArtifact
from wandb.sdk.data_types.table import PartitionedTable


def visual_samples(run):
    classes = ["猫", "狗", "鸟"]
    truth = np.array([0, 0, 1, 1, 2, 2])
    probabilities = np.array([
        [.85, .10, .05], [.36, .54, .10], [.15, .75, .10],
        [.10, .80, .10], [.12, .08, .80], [.15, .30, .55],
    ])
    predictions = probabilities.argmax(axis=1)

    frames = []
    for left in (16, 48, 80, 112):
        frame = Image.new("RGB", (160, 96), "#183149")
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
    Path("preview.html").write_text("<h2>评估结果</h2><p>6 条样本，5 条预测正确。</p>", encoding="utf-8")

    mask = np.zeros((96, 160), dtype=np.uint8)
    mask[72:, :] = 1
    annotated_image = wandb.Image(
        "preview.png", caption="程序生成的样本预览",
        boxes={"检测": {"box_data": [{
            "position": {"minX": 16, "minY": 25, "maxX": 44, "maxY": 53},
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
    bokeh_plot.line([1, 2, 3], [1.2, .7, .4])
    points = np.array([[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1]])
    Path("water.pdb").write_text(
        "HETATM    1  O   HOH A   1       0.000   0.000   0.000  1.00  0.00           O\n"
        "HETATM    2  H1  HOH A   1       0.957   0.000   0.000  1.00  0.00           H\n"
        "HETATM    3  H2  HOH A   1      -0.239   0.927   0.000  1.00  0.00           H\n"
        "CONECT    1    2    3\nEND\n", encoding="ascii",
    )
    partitioned = PartitionedTable("parts")
    partitions = InternalArtifact(f"run-{run.id}-partitioned", "run_table")
    for index, name in enumerate(classes, 1):
        partitions.add(wandb.Table(columns=["类别"], data=[[name]]), f"parts/{index:02d}")
    partitions.add(partitioned, "partitioned")
    run.log_artifact(partitions)
    return {
        "eval/confusion": wandb.plot.confusion_matrix(
            y_true=truth, preds=predictions, class_names=classes,
        ),
        "eval/precision_recall": wandb.plot.pr_curve(truth, probabilities, labels=classes),
        "eval/roc": wandb.plot.roc_curve(truth, probabilities, labels=classes),
        "eval/confidence": wandb.Histogram(probabilities.max(axis=1), num_bins=8),
        "eval/class_counts": wandb.plot.bar(
            wandb.Table(columns=["类别", "样本数"], data=[[name, 2] for name in classes]), "类别", "样本数",
        ),
        "eval/loss_curve": wandb.plot.line(
            wandb.Table(columns=["步数", "损失"], data=[[1, 1.0], [2, .5], [3, .3]]), "步数", "损失",
        ),
        "eval/score_scatter": wandb.plot.scatter(
            wandb.Table(columns=["样本", "置信度"], data=list(enumerate(probabilities.max(axis=1).tolist(), 1))),
            "样本", "置信度",
        ),
        "eval/score_histogram": wandb.plot.histogram(
            wandb.Table(columns=["置信度"], data=[[score] for score in probabilities.max(axis=1).tolist()]), "置信度",
        ),
        "eval/split_curves": wandb.plot.line_series(
            xs=[1, 2, 3], ys=[[1.0, .5, .3], [1.2, .7, .4]], keys=["训练", "验证"], xname="步数",
        ),
        "eval/joined_predictions": wandb.JoinedTable(
            wandb.Table(columns=["id", "真实类别"], data=[[1, "猫"], [2, "狗"]]),
            wandb.Table(columns=["id", "预测类别"], data=[[2, "狗"], [3, "鸟"]]), "id",
        ),
        "eval/partitioned": partitioned,
        "eval/predictions": wandb.Table(
            columns=["真实类别", "预测类别", "置信度", "预览"],
            data=[[classes[actual], classes[predicted], float(score), table_image]
                  for actual, predicted, score in zip(truth, predictions, probabilities.max(axis=1))],
        ),
        "media/images": [wandb.Image(frames[1], caption="程序生成的样本预览")],
        "media/annotated_image": [annotated_image],
        "media/audio": wandb.Audio("preview.wav", caption="440 Hz 测试音"),
        "media/video": wandb.Video("preview.gif", format="gif"),
        "media/html": wandb.Html("preview.html"),
        "media/point_cloud": wandb.Object3D(points, caption="四面体点云"),
        "media/water": wandb.Molecule("water.pdb", caption="水分子"),
        "model/graph": graph,
        "eval/plotly": wandb.Plotly(go.Figure(go.Scatter(x=[1, 2, 3], y=[1.0, .5, .3]))),
        "eval/bokeh": Bokeh(bokeh_plot),
        "eval/note": "6 条样本，5 条预测正确。",
    }
