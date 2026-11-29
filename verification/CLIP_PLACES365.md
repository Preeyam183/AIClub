# Room classification on Places365

Frozen SigLIP 2 Base with a small supervised classifier was the strongest candidate on both the development split and held-out images. Both encoders ran locally on Apple Silicon. This experiment evaluates still-image room labels and rejection of selected unrelated scenes. Walkthrough chapter quality needs a separate test.

## Held-out results

| Classifier | Accuracy on all 700 images | Accuracy on 450 room images | Room images given a name | Out-of-scope images given a room name |
| --- | ---: | ---: | ---: | ---: |
| Current zero-shot CLIP | 57.7% | 77.1% | 96.7% | 77.2% |
| CLIP with simpler prompts | 61.0% | 84.2% | 97.3% | 80.8% |
| Frozen CLIP + logistic regression | 85.1% | 82.9% | 95.1% | 10.8% |
| Frozen SigLIP 2 Base + logistic regression | 89.7% | 87.6% | 96.7% | 6.4% |

The SigLIP 2 classifier correctly labeled 394 of 450 in-scope images and rejected 234 of 250 unrelated images. Among the in-scope images it named, 90.6% were correct. Living rooms and entrances were its weakest categories.

| Ground truth | Current CLIP correct | SigLIP 2 classifier correct |
| --- | ---: | ---: |
| Bedroom | 47/50 | 50/50 |
| Kitchen | 48/50 | 46/50 |
| Bathroom | 47/50 | 50/50 |
| Living room | 28/50 | 35/50 |
| Dining area | 40/50 | 44/50 |
| Hallway | 49/50 | 43/50 |
| Closet | 44/50 | 44/50 |
| Entrance | 6/50 | 36/50 |
| Balcony | 38/50 | 46/50 |
| Out of scope | 57/250 | 234/250 |

## Method

- Used the Places365-Standard validation archives. Selected 100 images per source category for nine RentCheck room classes and five out-of-scope classes. The unrelated classes were airport terminal, bookstore, home office, laundromat, and supermarket. Split each source category 50/50 with seed 183, yielding 700 development and 700 held-out images.
- Ran the current CLIP prompts, decoys, and 0.35 cutoff without temporal smoothing because the images are independent. The alternate zero-shot run selected simpler prompts and a 0.35 cutoff on development images.
- Kept encoder weights frozen. Used stratified five-fold development predictions to select the logistic regression regularization and abstention threshold by balanced accuracy. Then fit each classifier on the 700 development images. CLIP selected C=1 and threshold 0.25. SigLIP 2 selected C=0.1 and threshold 0, relying on the learned out-of-scope class to abstain.
- The split separates image files. It cannot establish that properties are disjoint or predict performance on near-duplicate video frames, doorway transitions, or open-plan rooms. The out-of-scope rejection rate applies to the five tested categories.

Compare both frozen classifiers on consented phone walkthroughs split by property before changing the production room labeler. Score complete chapters as well as named-label accuracy and coverage.

## Reproduce

From the repository root, install the tested dependencies into a virtual environment. The two Places365 archives came from the official MIT data host. The benchmark pins model revisions and downloads weights to the local Hugging Face cache.

```sh
uv venv --python 3.12
uv pip install torch==2.15.0 transformers==4.57.6 numpy==2.5.5 pillow==13.0.0 scikit-learn==1.9.1
mkdir -p out_clip_eval
curl -fL https://data.csail.mit.edu/places/places365/val_256.tar -o out_clip_eval/val_256.tar
curl -fL https://data.csail.mit.edu/places/places365/filelist_places365-standard.tar -o out_clip_eval/filelist_places365-standard.tar
HF_HUB_DISABLE_XET=1 .venv/bin/python -m verification.clip_places365 \
  --images out_clip_eval/val_256.tar \
  --filelist out_clip_eval/filelist_places365-standard.tar \
  --output out_clip_eval/results.json
```

The JSON report includes confusion matrices, development scores, and model revisions.

Dataset and checkpoints. [Places365 development kit](https://github.com/zhoubolei/places_devkit) · [CLIP ViT-B/32](https://huggingface.co/openai/clip-vit-base-patch32) · [SigLIP 2 Base](https://huggingface.co/google/siglip2-base-patch16-224)
