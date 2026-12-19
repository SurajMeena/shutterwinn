"""Score matched image regions using a local DINOv2 checkpoint."""
import json
from pathlib import Path
import sys


def score(model_dir, folder, count):
    import torch
    from PIL import Image
    from transformers import AutoConfig, AutoImageProcessor, AutoModel

    config = AutoConfig.from_pretrained(model_dir, local_files_only=True, trust_remote_code=False)
    if config.model_type not in {"dinov2", "dinov2_with_registers"}:
        raise ValueError("Expected a DINOv2 checkpoint.")
    processor = AutoImageProcessor.from_pretrained(model_dir, local_files_only=True, trust_remote_code=False)
    model = AutoModel.from_pretrained(model_dir, config=config, local_files_only=True,
                                      trust_remote_code=False, use_safetensors=True).eval()
    device = "cuda" if torch.cuda.is_available() else "mps" if torch.backends.mps.is_available() else "cpu"
    torch.set_num_threads(min(4, torch.get_num_threads()))
    try:
        model.to(device)
    except RuntimeError:
        device = "cpu"
        model.to(device)

    batch_size = 16 if device != "cpu" else 8
    offset = 0
    vectors = []
    while offset < count * 2:
        images = []
        for index in range(offset, min(offset + batch_size, count * 2)):
            with Image.open(folder / f"{index}.jpg") as image:
                images.append(image.convert("RGB"))
        try:
            inputs = processor(images=images, return_tensors="pt").to(device)
            with torch.inference_mode():
                features = model(**inputs).last_hidden_state[:, 0]
                vectors.append(torch.nn.functional.normalize(features, dim=-1).cpu())
        except RuntimeError:
            if batch_size > 2:
                batch_size //= 2
            elif device != "cpu":
                device = "cpu"
                model.to(device)
            else:
                raise
            continue
        offset += len(images)
        temporary = folder / "model-progress.tmp"
        temporary.write_text(json.dumps(offset))
        temporary.replace(folder / "model-progress.json")
    vectors = torch.cat(vectors).reshape(count, 2, -1)
    return (vectors[:, 0] * vectors[:, 1]).sum(dim=1).tolist()


if __name__ == "__main__":
    model, target, count = sys.argv[1:]
    folder = Path(target)
    (folder / "scores.json").write_text(json.dumps(score(model, folder, int(count))))
