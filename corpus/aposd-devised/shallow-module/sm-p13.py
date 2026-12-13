"""Access to the hosted message queue used by the billing workers."""


class QueueGateway:
    """Gateway to the hosted queue service.

    ``client`` is the vendor SDK client for the region the billing workers
    run in; every method returns the service response as a dict.
    """

    def __init__(self, client):
        self._client = client

    def create_queue(self, queue_name, attributes=None, tags=None):
        """Create a queue and return the service response."""
        arguments = {"QueueName": queue_name}
        if attributes:
            arguments["Attributes"] = attributes
        if tags:
            arguments["tags"] = tags
        return self._client.create_queue(**arguments)

    def delete_queue(self, queue_url):
        """Delete a queue."""
        return self._client.delete_queue(QueueUrl=queue_url)

    def list_queues(self, queue_name_prefix="", max_results=100, next_token=None):
        """List queues whose names start with a prefix."""
        arguments = {"QueueNamePrefix": queue_name_prefix, "MaxResults": max_results}
        if next_token:
            arguments["NextToken"] = next_token
        return self._client.list_queues(**arguments)

    def get_queue_attributes(self, queue_url, attribute_names=("All",)):
        """Return the attributes of a queue."""
        return self._client.get_queue_attributes(
            QueueUrl=queue_url, AttributeNames=list(attribute_names)
        )

    def send_message(self, queue_url, message_body, delay_seconds=0, message_attributes=None):
        """Send one message."""
        arguments = {"QueueUrl": queue_url, "MessageBody": message_body}
        if delay_seconds:
            arguments["DelaySeconds"] = delay_seconds
        if message_attributes:
            arguments["MessageAttributes"] = message_attributes
        return self._client.send_message(**arguments)

    def receive_message(self, queue_url, max_number_of_messages=1, wait_time_seconds=0,
                        visibility_timeout=None):
        """Receive up to max_number_of_messages messages."""
        arguments = {"QueueUrl": queue_url, "MaxNumberOfMessages": max_number_of_messages}
        if wait_time_seconds:
            arguments["WaitTimeSeconds"] = wait_time_seconds
        if visibility_timeout is not None:
            arguments["VisibilityTimeout"] = visibility_timeout
        return self._client.receive_message(**arguments)

    def delete_message(self, queue_url, receipt_handle):
        """Delete a received message."""
        return self._client.delete_message(QueueUrl=queue_url, ReceiptHandle=receipt_handle)

    def change_message_visibility(self, queue_url, receipt_handle, visibility_timeout):
        """Change how long a received message stays hidden."""
        return self._client.change_message_visibility(
            QueueUrl=queue_url,
            ReceiptHandle=receipt_handle,
            VisibilityTimeout=visibility_timeout,
        )

    def purge_queue(self, queue_url):
        """Remove every message from a queue."""
        return self._client.purge_queue(QueueUrl=queue_url)
