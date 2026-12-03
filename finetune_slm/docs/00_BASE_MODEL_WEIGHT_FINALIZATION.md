# 00. Finalising the Qwen3-0.6B base weights before fine-tuning

This is the model-preparation story before dataset training began: which Qwen weights we selected, how we pinned them, why we converted them to OpenVINO, how we checked the conversion, and which copy was actually used for fine-tuning.

## 1. The short answer

We selected the Hugging Face model `Qwen/Qwen3-0.6B` at the exact revision `c1899de289a04d12100db370d81485cdf75e47ca`. We kept that original Hugging Face checkpoint as the clean, unchanged base for training. Separately, we converted the same revision to OpenVINO FP16 for local inference on the Intel laptop.

**The OpenVINO files were not the training base.** Training used the original Hugging Face model files, loaded by Transformers and PEFT. This separation matters: OpenVINO is the runtime format used for inference, while the training code needs the model in a format it can load and adapt.

## 2. Which model we chose and how we pinned it

| Item | What we used |
|---|---|
| Hugging Face model | `Qwen/Qwen3-0.6B` |
| Exact revision | `c1899de289a04d12100db370d81485cdf75e47ca` |
| Architecture | Qwen3ForCausalLM; 28 layers, hidden size 1,024, 16 attention heads and 8 key-value heads |
| Original weights | 751,632,384 parameters in 311 BF16 tensors; about 1.5 GB |
| Original model file | `model.safetensors` |

We used the same pinned revision as the earlier prompt-engineering baseline. That made the baseline and fine-tuning start from the same model weights, rather than comparing different model releases. The Hugging Face files were kept in the standard model layout under `finetune_slm/models/base_qwen3_0.6b/base_model/`, and `CHECKSUMS.sha256` records hashes for the files. The conversion record independently records the source revision and hashes, including the source `model.safetensors`.

The repository records the model ID, pinned revision, and file hashes. It does not preserve a separate download command or a download log, so this document does not claim a particular command-line download method. The conversion record does show that the export itself read a local snapshot with `HF_HUB_OFFLINE=1`.

## 3. Why we made an OpenVINO copy

The existing local inference machine has an Intel UHD Graphics 620 iGPU. OpenVINO was the runtime already used for the application's local model inference, so exporting the base model to OpenVINO let us test and run it on that hardware. This was an inference/runtime decision, not a change to the training algorithm or a new training checkpoint.

We used the isolated Python 3.12.3 OpenVINO environment recorded in EXP_002 (OpenVINO 2026.4.1). The actual export was:

```text
optimum-cli export openvino --model <local snapshot path> --task text-generation-with-past --weight-format fp16 models/Qwen3-0.6B-ov-fp16
```

It ran offline from the already-acquired local Hugging Face snapshot. The export requested **FP16 weights**, not INT8 or INT4 quantisation. It transformed the source BF16 model weights into an OpenVINO IR and also exported the OpenVINO tokenizer and detokenizer. The resulting directory contains 11 files, including `openvino_model.xml` and `openvino_model.bin`; the model binary is 1,192,100,233 bytes.

## 4. How we checked and accepted the conversion

We checked both the weight values and inference behaviour rather than treating a successful export as sufficient:

* **Source and exported weights:** the 311 source tensors were BF16 and finite. The exported model had 595 FP16 and 114 FP32 constants; none contained NaN or infinity, and the validator could read all of them.
* **BF16-to-FP16 range:** no source value exceeded FP16's maximum of 65,504, so there was no overflow risk in the converted weights. The validator counted 705 very small non-zero source values that round down to zero in FP16. This is a real precision caveat; the recorded range check found no overflow.
* **Output comparison:** the long-context report records that all eight OpenVINO CPU/GPU outputs were byte-identical to one another and to the Hugging Face float32 reference for the same synthetic, non-clinical prompt. This is a useful parity check for that test, not a claim that every possible prompt will always produce identical text.
* **Artifact identity:** `conversion_record.json` records hashes and sizes for the exported files; `weight_validation.json` records the numerical checks.

On that evidence, we kept the FP16 OpenVINO export for the inference experiments and application runtime. EXP_002's hardware and conversion work is described in more detail under `finetune_slm/experiments/qwen3_0.6b/EXP_002_QWEN3_0.6B_GPU_DIRECT/`.

## 5. Which copy became the fine-tuning starting point

We did **not** feed `openvino_model.bin` to the fine-tuning script. We transferred the original Hugging Face-format base model to the GPU machine as `base_model/` (then at `/data/finetune/model_qwen3_0.6b/base_model`; it is now documented under `finetune_slm/models/base_qwen3_0.6b/base_model/`). The checksums were kept so the transferred files could be checked against the pinned source.

The training script loads that path with Transformers, then PEFT attaches the LoRA layers. The base model is frozen: training updates the adapter weights, not the original Qwen weights. The Azure T4 run used FP16 base weights because the T4 setup had no BF16 support; the LoRA weights stayed FP32. That runtime cast is separate from the OpenVINO export.

In short, we kept two purpose-specific representations of the **same pinned starting model**:

| Copy | Format and purpose |
|---|---|
| Fine-tuning base | Original Hugging Face model files; loaded by Transformers/PEFT; frozen during LoRA training |
| Local inference model | OpenVINO IR, FP16; used by OpenVINO inference on the Intel laptop |

## 6. What happened next: dataset, training, and later deployment weights

After freezing the base-model identity, we prepared the training data and then ran supervised fine-tuning. The round-1 corpus contains 4,200 synthetic encounters: 2,856 for training, 250 for validation, 973 in the locked tests, and 121 held in reserve. Batch 1 stayed out of training so it could serve as the benchmark. The dataset, split, and their limitations are documented in [02_DATASETS.md](02_DATASETS.md).

Round 1 used LoRA with rank 64 on the T4. Later, the selected adapter was merged into a Hugging Face model and that **trained** model was converted to OpenVINO for deployment. That later merge/export is downstream of training; it is not the same operation as preparing the untouched base weights described here. The training settings and checkpoint selection are in [04_TRAINING_ROUND1.md](04_TRAINING_ROUND1.md), and the baseline-versus-trained decision is in [10_LLM_JUDGE_AND_FINAL_SELECTION.md](10_LLM_JUDGE_AND_FINAL_SELECTION.md).

## Questions likely to come up in a presentation

**Did we fine-tune the OpenVINO model?** No. We trained from the original Hugging Face-format base model. OpenVINO FP16 was for inference.

**Why keep both versions?** They serve different tools: Transformers/PEFT for training, OpenVINO for the Intel inference runtime. Keeping the same pinned source revision makes their starting weights traceable.

**Did conversion quantise the model to INT8 or INT4?** No. It exported FP16 weights. The small-value underflow count is documented above; the recorded conversion checks found no overflow or non-finite weights.

**What does “finalised base weight” mean here?** Before training, it means the Hugging Face source revision and its files were fixed and checksummed. It does not mean the final trained checkpoint. The trained checkpoint was selected later using validation and evaluation results.
