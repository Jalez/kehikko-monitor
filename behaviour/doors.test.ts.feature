Feature: Monitor doors

  @UC-MONITOR-16
  Scenario: an agent requests health
    When an agent requests health
    Then the heaviest work appears first

  @UC-MONITOR-17
  Scenario: an agent requests traffic
    When an agent requests traffic
    Then the report uses the host record
