"""Narrow handle on the artifact bucket used by the build farm."""

import boto3


class ArtifactBucket:
    def __init__(self, bucket_name, region="eu-west-1"):
        self._bucket = boto3.resource("s3", region_name=region).Bucket(bucket_name)

    def upload(self, key, path):
        self._bucket.upload_file(Filename=path, Key=key)

    def download(self, key, path):
        self._bucket.download_file(Key=key, Filename=path)


def publish(bucket, build):
    for artifact in build.artifacts:
        bucket.upload(f"{build.commit}/{artifact.name}", artifact.path)


def restore(bucket, commit, names, workdir):
    for name in names:
        bucket.download(f"{commit}/{name}", f"{workdir}/{name}")
