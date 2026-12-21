Feature: Monitor tell

  @UC-MONITOR-18
  Scenario: an agent runs heavy work outside the queue
    When an agent runs heavy work outside the queue
    Then the agent receives one notice

  @UC-MONITOR-19
  Scenario: I disable Tell agents
    When I disable Tell agents
    Then notices stop
