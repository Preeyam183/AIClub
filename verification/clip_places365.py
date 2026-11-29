"""Evaluate RentCheck CLIP and a frozen-embedding classifier on Places365."""

import argparse
from io import BytesIO
import json
from pathlib import Path, PurePosixPath
import tarfile

import numpy as np
from PIL import Image
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import balanced_accuracy_score, confusion_matrix
from sklearn.model_selection import StratifiedKFold, cross_val_predict
import torch

from services.ai.spatial.rooms import ClipRoomClassifier, DECOY_PROMPTS, ROOM_PROMPTS

CLIP_REVISION = "3d74acf9a28c67741b2f4f2ea7635f0aaf6f0268"
SIGLIP_REVISION = "75de2d55ec2d0b4efc50b3e9ad70dba96a7b2fa2"
SEED = 183
SOURCE_CLASSES = {
    "/b/bedroom": "bedroom",
    "/k/kitchen": "kitchen",
    "/b/bathroom": "bathroom",
    "/l/living_room": "living room",
    "/d/dining_room": "dining area",
    "/c/corridor": "hallway",
    "/c/closet": "closet",
    "/e/entrance_hall": "entrance",
    "/b/balcony/interior": "balcony",
    "/a/airport_terminal": "unsure",
    "/b/bookstore": "unsure",
    "/h/home_office": "unsure",
    "/l/laundromat": "unsure",
    "/s/supermarket": "unsure",
}
LABELS = [*ROOM_PROMPTS, "unsure"]
UNSURE = LABELS.index("unsure")
THRESHOLDS = (0, 0.25, 0.35, 0.45, 0.55, 0.65, 0.75, 0.85, 0.9)


def load_examples(filelist):
    with tarfile.open(filelist) as files:
        categories = files.extractfile("categories_places365.txt").read().decode().splitlines()
        annotations = files.extractfile("places365_val.txt").read().decode().splitlines()
    class_ids = {int(index): name for name, index in (line.split() for line in categories)}
    by_category = {name: [] for name in SOURCE_CLASSES}
    for filename, index in (line.split() for line in annotations):
        name = class_ids[int(index)]
        if name in by_category:
            by_category[name].append(PurePosixPath(filename).name)
    rng = np.random.default_rng(SEED)
    examples = []
    for category, filenames in by_category.items():
        if len(filenames) != 100 or len(set(filenames)) != 100:
            raise ValueError(f"Expected 100 unique validation images for {category}.")
        filenames = rng.permutation(sorted(filenames))
        label = LABELS.index(SOURCE_CLASSES[category])
        examples.extend((filename, label, category, index < 50) for index, filename in enumerate(filenames))
    # Read uncompressed tar members in filename order and keep the split separately.
    return sorted(examples)


def text_embeddings(classifier, prompts, device):
    texts = [prompt for group in prompts for prompt in group]
    tokens = classifier.processor(text=texts, return_tensors="pt", padding=True).to(device)
    features = torch.nn.functional.normalize(classifier.model.get_text_features(**tokens))
    groups = features.split([len(group) for group in prompts])
    return torch.nn.functional.normalize(torch.stack([group.mean(dim=0) for group in groups]))


@torch.inference_mode()
def embed(model, archive, examples, device, batch_size):
    classifier = ClipRoomClassifier(str(model))
    classifier.model.to(device)
    stock = classifier.room_emb.to(device)
    simple = text_embeddings(classifier, [
        *[[f"a photo of {article} {name}"] for name, article in [
            ("bedroom", "a"), ("kitchen", "a"), ("bathroom", "a"), ("living room", "a"),
            ("dining room", "a"), ("hallway", "a"), ("closet", "a"),
            ("entrance hall", "an"), ("balcony", "a"),
        ]],
        *DECOY_PROMPTS.values(),
    ], device)
    scale = classifier.scale.to(device)
    features, stock_probs, simple_probs = [], [], []
    for batch in image_batches(archive, examples, batch_size, "CLIP"):
        inputs = classifier.processor(images=batch, return_tensors="pt").to(device)
        encoded = torch.nn.functional.normalize(classifier.model.get_image_features(**inputs))
        features.append(encoded.cpu().numpy())
        stock_probs.append((scale * encoded @ stock.T).softmax(dim=-1).cpu().numpy())
        simple_probs.append((scale * encoded @ simple.T).softmax(dim=-1).cpu().numpy())
    return [np.concatenate(parts) for parts in (features, stock_probs, simple_probs)]


def image_batches(archive, examples, batch_size, name):
    with tarfile.open(archive) as images:
        files = {PurePosixPath(member.name).name: member for member in images if member.isfile()}
        for start in range(0, len(examples), batch_size):
            batch = []
            for filename, *_ in examples[start:start + batch_size]:
                with Image.open(BytesIO(images.extractfile(files[filename]).read())) as image:
                    batch.append(image.convert("RGB"))
            yield batch
            if start % (batch_size * 5) == 0 or start + batch_size >= len(examples):
                print(f"{name}: embedded {start + len(batch)}/{len(examples)} images", flush=True)


@torch.inference_mode()
def embed_siglip(model_path, archive, examples, device, batch_size):
    from transformers import AutoImageProcessor, AutoModel

    processor = AutoImageProcessor.from_pretrained(model_path, use_fast=False)
    model = AutoModel.from_pretrained(model_path).to(device).eval()
    features = []
    for batch in image_batches(archive, examples, batch_size, "SigLIP 2"):
        inputs = processor(images=batch, return_tensors="pt").to(device)
        encoded = torch.nn.functional.normalize(model.get_image_features(**inputs))
        features.append(encoded.cpu().numpy())
    return np.concatenate(features)


def predict(probs, threshold):
    best = probs.argmax(axis=1)
    return np.where((best < UNSURE) & (probs.max(axis=1) >= threshold), best, UNSURE)


def metrics(labels, probs, threshold):
    predicted = predict(probs, threshold)
    known = labels != UNSURE
    named = predicted != UNSURE
    selected = known & named
    correct = predicted == labels
    return {
        "overallAccuracy": float(correct.mean()),
        "balancedAccuracy": float(balanced_accuracy_score(labels, predicted)),
        "roomAccuracy": float(correct[known].mean()),
        "roomCoverage": float(named[known].mean()),
        "accuracyWhenNamed": float(correct[selected].mean()) if selected.any() else None,
        "outOfScopeFalseRoomRate": float(named[~known].mean()),
        "confusionMatrix": confusion_matrix(labels, predicted, labels=range(len(LABELS))).tolist(),
    }


def tune(labels, candidates):
    return max(
        (balanced_accuracy_score(labels, predict(probs, threshold)), name, threshold)
        for name, probs in candidates.items()
        for threshold in THRESHOLDS
    )


def fit_probe(features, labels, dev):
    cv = StratifiedKFold(n_splits=5, shuffle=True, random_state=SEED)
    probe_candidates = {str(c): LogisticRegression(C=c, class_weight="balanced", max_iter=1000)
                        for c in (0.1, 1.0, 10.0)}
    # A constant rescaling keeps the useful regularization range small.
    features = features * 20
    oof = {
        name: cross_val_predict(model, features[dev], labels[dev], cv=cv, method="predict_proba")
        for name, model in probe_candidates.items()
    }
    probe_score, strength, probe_threshold = tune(labels[dev], oof)
    probe = probe_candidates[strength].fit(features[dev], labels[dev])
    return {
        "C": float(strength), "threshold": probe_threshold, "developmentBalancedAccuracy": probe_score,
        **metrics(labels[~dev], probe.predict_proba(features[~dev]), probe_threshold),
    }


def evaluate(examples, features, stock, simple, siglip_features):
    labels = np.array([label for _, label, _, _ in examples])
    dev = np.array([is_dev for *_, is_dev in examples])
    models = {"shipped-prompts": stock, "simple-prompts": simple}
    dev_score, prompt, zero_threshold = tune(labels[dev], {name: value[dev] for name, value in models.items()})
    test_labels = labels[~dev]
    candidates = {
        "tunedZeroShot": {
            "prompts": prompt, "threshold": zero_threshold, "developmentBalancedAccuracy": dev_score,
            **metrics(test_labels, models[prompt][~dev], zero_threshold),
        },
        "clipProbe": fit_probe(features, labels, dev),
        "siglipProbe": fit_probe(siglip_features, labels, dev),
    }
    return {
        "labels": LABELS,
        "developmentSize": int(dev.sum()),
        "heldOutSize": int((~dev).sum()),
        "testImagesPerLabel": [int((test_labels == label).sum()) for label in range(len(LABELS))],
        "recommendedByDevelopment": max(candidates, key=lambda key: candidates[key]["developmentBalancedAccuracy"]),
        "stock": {"threshold": 0.35, **metrics(test_labels, stock[~dev], 0.35)},
        **candidates,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--images", type=Path, required=True)
    parser.add_argument("--filelist", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--batch", type=int, default=32)
    args = parser.parse_args()
    from huggingface_hub import snapshot_download

    model = snapshot_download(
        "openai/clip-vit-base-patch32", revision=CLIP_REVISION,
        allow_patterns=["config.json", "preprocessor_config.json", "tokenizer*", "merges.txt",
                        "vocab.json", "special_tokens_map.json", "pytorch_model.bin"],
    )
    device = "cuda" if torch.cuda.is_available() else "mps" if torch.backends.mps.is_available() else "cpu"
    examples = load_examples(args.filelist)
    siglip_model = snapshot_download(
        "google/siglip2-base-patch16-224", revision=SIGLIP_REVISION,
        allow_patterns=["config.json", "preprocessor_config.json", "model.safetensors"],
    )
    results = evaluate(
        examples, *embed(model, args.images, examples, device, args.batch),
        embed_siglip(siglip_model, args.images, examples, device, args.batch),
    )
    results.update(clipRevision=CLIP_REVISION, siglipRevision=SIGLIP_REVISION, splitSeed=SEED, device=device)
    args.output.write_text(json.dumps(results, indent=2) + "\n")


if __name__ == "__main__":
    main()
